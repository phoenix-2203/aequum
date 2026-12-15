<p><img src="docs/brand/aequum-lockup-accent.svg" height="56" alt="Aequum logo: two squares of the same size, one solid orange for the token and one open for the dollar, beside the name Aequum"></p>

# Aequum

![Solana mainnet](https://img.shields.io/badge/Solana-mainnet-ff5a1f)
![Tests: 102 passing](https://img.shields.io/badge/tests-102%20passing-7fc8a9)
![Judge check](https://img.shields.io/badge/npm%20run%20judge-passing-7fc8a9)
[![License: MIT](https://img.shields.io/badge/License-MIT-ece6d8.svg)](LICENSE)

**Pay a dollar amount in a Solana token, at a fair rate anyone can check.**

Teams promise bounties, grants and contributor pay in dollars, then pay in their own token. Aequum works out how many tokens a dollar payout is worth under a rule you pick (spot, or a 7- or 30-day CoinGecko average), gets a live quote for what each recipient would actually receive if they sold, pays the part that can't be sold cheaply in USDC instead, and pays everyone in one wallet approval. Each payout transaction carries the hash of its rate sheet, so anyone can recompute the rate and every amount later.

- **Try it:** <https://aequum.duckdns.org> · the live calculator on the home page needs no wallet (pick a token and an amount). In the app at [/app](https://aequum.duckdns.org/app), paste recipients and dollar amounts and press **Price it**: no wallet needed to see the full rate sheet (about 10 seconds; pricing signs nothing). Connect a Solana wallet only to pay
- **Watch it:** _demo video (under 3 minutes) added at submission_
- **Check every claim in one command** (read-only, no wallet, no API key needed; about 1–2 minutes keyless, faster with a free CoinGecko Demo key in `.env`): `npm ci && npm run judge`
- **Real mainnet payouts** (1 minute each): [2 recipients paid in JUP](https://aequum.duckdns.org/r/3fW6axnW4XHtnLQW58FbNcCTDaFGGpmbpG2Ks445sahgXyPLu5aQ9m9gX3jRHGrmA1mMzeSkmyp2N3gxHaGHbdgw) ([Solscan](https://solscan.io/tx/3fW6axnW4XHtnLQW58FbNcCTDaFGGpmbpG2Ks445sahgXyPLu5aQ9m9gX3jRHGrmA1mMzeSkmyp2N3gxHaGHbdgw)) and [JUP vested in Jupiter Lock, daily over 30 days](https://aequum.duckdns.org/r/9pP3jqFErbtmVWPEYMLSDGCeWBBwMrdaURuFRuNGQRNcQtwAa3ffE1dNdn9BnGNp1dax8ZXBX3DiMgsy4F6MegD) ([Solscan](https://solscan.io/tx/9pP3jqFErbtmVWPEYMLSDGCeWBBwMrdaURuFRuNGQRNcQtwAa3ffE1dNdn9BnGNp1dax8ZXBX3DiMgsy4F6MegD))
- **Check a payout:** `npm run verify -- <transaction signature>`, or open `/r/<signature>` on the site

Built for **Long Tail: a Coingecko API Hackathon on Solana** (Superteam Earn), **Trading & Financial Markets** track: execution-cost sizing for token distributions. Aequum quotes the exit at the batch's size, sizes the token leg to a loss limit, and settles the rest in USDC. Everything in this repo was built from 1 December 2026 onwards.

![The Aequum home page in light mode: a live calculator shows how many PENGUIN tokens $5,000 is, what they would sell for right now, the hidden cost of selling, and how Aequum would split the payout between PENGUIN and USDC](docs/screenshots/home-light.jpg)

**Contents:** [The problem](#the-problem) · [How it works](#how-it-works) · [What makes it different](#what-makes-it-different) · [How it compares](#how-it-compares) · [When money moves](#when-money-moves) · [How CoinGecko API is used](#how-coingecko-api-is-used) · [How Solana is used](#how-solana-is-used) · [Screens](#screens) · [What has been verified](#what-has-been-verified) · [Trust model and limits](#trust-model-and-limits) · [Architecture](#architecture) · [Run it](#run-it) · [Roadmap](#roadmap) · [Team](#team)

## The problem

A payout promised in dollars and paid in a thin token is worth less than it says, and nobody agrees on the rate.

On 14 December 2026, live Jupiter quotes said that **$5,000 paid in PENGUIN** (a CoinGecko-listed Solana token with a pool of about $215,000) **would sell for $4,700 to $4,771** over the afternoon: a 4.5% to 6% pay cut the recipient finds out about only when they sell. The same $5,000 in JUP lost 0.1% to 0.3%. Aequum's home page shows these quotes live.

![A live table on the Aequum home page: what $5,000 of each of five Solana tokens sells for right now, ordered from the biggest loss to the smallest, with four sourced facts below](docs/screenshots/problem.jpg)

![A live chart on the Aequum home page: the cost of selling a payout rises steeply with its size for thin tokens like PENGUIN and AGENC, and stays near zero for JUP](docs/screenshots/exit-curve.jpg)

Paying in your own token is common, and the rate question is old:

- KodaDot's contributor rewards say [the reward amount is in USD, paid in DOT](https://github.com/kodadot/nft-gallery/blob/main/REWARDS.md).
- Hummingbot [pays bounties in its own HBOT token by default](https://hummingbot.org/blog/launching-usdc-payouts-for-bounty-recipients/), and charges a fee for choosing USDC instead.
- NEAR's Community Fund [prices proposals in USD, converts at submission, asks proposers to include the rate, and suggests a 30-day average](https://gov.near.org/t/community-fund-processes-usd-pricing/5489/).
- Hedgey found that most native-token payments to contributors [were sold almost immediately, moving the price down](https://hedgey.mirror.xyz/5p1brRD9_JRLheP0hn1BI99w1hl2puSOgKm8-zxCtLA).

Today the rate is picked by hand, the exit cost isn't checked at all, and the recipient can't verify either.

## How it works

```
 dollars owed ─▶ 1. Rate ─▶ 2. Exit ─▶ 3. Split ─▶ 4. Pay ─▶ 5. Receipt
                 CoinGecko   Jupiter     token +     one wallet  anyone
                 spot or     quote at    USDC        approval    recomputes
                 7/30-day    each size                           from the hash
                 average                                         in the memo
```

1. **Rate.** Spot price, or the mean of CoinGecko prices over whole UTC days that have already closed, so a payer can't pick a lucky hour ([`src/core/sheet.ts`](src/core/sheet.ts)).
2. **Exit.** Live Jupiter quotes at five sizes show what selling costs, measured against the pool's own price from a ~$10 reference sale, so a gap between CoinGecko and the pool isn't mistaken for a cost of size. That gap is recorded and shown separately ("CoinGecko spot is 2.8% above what the pool pays"). The home calculator and the app share one sizing routine ([`src/core/split.ts`](src/core/split.ts), [`src/server/build.ts`](src/server/build.ts)).
3. **Split.** Recipients who sell on the same day sell into the same pool, so the limit applies to the whole batch: Aequum quotes the batch at five sizes, finds how much can be sold within your limit (default 2%), and gives every line the same share in the token and the rest in USDC. One more quote of the batch's whole token leg confirms it and is kept in the sheet ([`src/core/split.ts`](src/core/split.ts)). Ten $500 payouts and one $5,000 payout move the same amount to USDC.
4. **Pay.** Lines are packed into as few transactions as fit; one approval signs them all ([`src/core/tx.ts`](src/core/tx.ts)).
   **Optional vesting.** Tick "Vest the token part" and each recipient's tokens go into a [Jupiter Lock](https://lock.jup.ag) escrow instead: a cliff, then monthly or daily unlocks. The lock can't be cancelled or redirected by anyone, Jupiter Lock charges no fee, and the escrow costs about 0.002 SOL of rent per recipient. The schedule is part of the hashed sheet ([`src/core/vesting.ts`](src/core/vesting.ts)).
5. **Receipt.** Every transaction's memo holds `aequum:v1:<sheet hash>:<first>-<last line>`. The receipt page and `npm run verify` recompute the rate, every amount and every transfer, and for vesting lines check the escrow's recipient, schedule and deposit ([`src/server/verify.ts`](src/server/verify.ts)). A recipient's own link, `/r/<signature>?to=<wallet>`, shows just their line, its check and, for vesting, the dates and amounts of their unlocks with a link to claim on [lock.jup.ag](https://lock.jup.ag).
   **Short of the token?** If your wallet holds too little of it, a "Swap into JUP here" button opens [Jupiter Plugin](https://plugin.jup.ag) inside the page, using the wallet you already connected. It's set to the payout token and pre-filled with the USDC that buys what you're missing (from the pool's price in the sheet, plus 3%). The swap is an ordinary Jupiter swap in your wallet before the payout; Aequum adds no fee, and the balance is checked again when it lands ([`web/JupSwap.tsx`](web/JupSwap.tsx)).
   **Optional: promise in your recipient's currency.** Pick NGN, EUR, GBP or nine other currencies and type each amount in it (₦250,000, say). Aequum turns every line into dollars once, at CoinGecko's price of USDC in that currency, rounded up to the cent so nobody gets less than promised; then the rate, exit and split work as above. The exchange rate, the two prices it came from and each promise are kept in the sheet, and the receipt recomputes the dollar amounts and checks the rate against CoinGecko's USDC prices in that currency around the same time ([`src/core/fiat.ts`](src/core/fiat.ts)).
6. **Records.** After paying, and from any receipt, download a CSV of every line (dollar amount, rate, tokens, USDC, transaction) or the same in Awaken Tax's import layout; receipts also save as PDF ([`src/core/csv.ts`](src/core/csv.ts)). Recipients can be uploaded as a CSV file (address, amount, optional label) with an error for every bad row; labels stay in the browser and go only into your own CSV, never into the public sheet. After paying, download the rate sheet itself as JSON.

![The receipt for a real vested payout on mainnet: every check passes, including line 1 locked for the recipient in full in a Jupiter Lock escrow, daily over 30 days](docs/screenshots/real-vesting-receipt.jpg)

![A receipt from the Aequum home page, filled with live numbers for a $5,000 PENGUIN payout: the CoinGecko rate, tokens owed, what they sell for now, the hidden cost, the split between PENGUIN and USDC, and the sheet hash that goes in the memo, stamped verified](docs/screenshots/receipt.jpg)

## What makes it different

- **The exit is priced, not assumed.** Each payout shows what it fetches when sold, from a live quote at that size.
- **It sizes the payout.** It pays in the token up to a loss limit you set and the rest in USDC, instead of all or nothing.
- **The rate is a rule, not a choice.** Averages use closed UTC days only, and a spot price far from the average raises a warning (as with PENGUIN above).
- **Amounts never short the recipient.** Every amount is exact integer math, rounded up to the token's smallest unit. Token-2022 transfer fees are grossed up, and tokens with transfer hooks or frozen-by-default accounts are refused.
- **Every payout can be re-checked.** The memo on chain names the sheet by its hash; the checks need no trust in this server.

## How it compares

| | Rate picked by hand | Payroll tools for stablecoins | Aequum |
|---|---|---|---|
| Pays a dollar amount in a long-tail token | Yes, at whatever rate | Mostly stablecoins | Yes |
| Rate rule anyone can recompute | No | Not applicable | Yes, hashed into the memo |
| Cost of selling checked before paying | No | Not applicable | Yes, live quotes per line and for the whole batch |
| Pays the unsellable part in USDC | No | No | Yes, up to your limit |
| Vesting | No | Some, often paid | Yes: Jupiter Lock, no fee, can't be cancelled |
| Records for tax and accounting | Spreadsheets by hand | Built in | CSV per payout, plus Awaken Tax layout |
| Payroll compliance (contracts, KYC, filings) | No | Often yes | Out of scope: use alongside a payroll tool |

## When money moves

- **Pricing moves nothing.** Building a rate sheet signs nothing and needs no funds.
- **Only the payer signs.** The payer's wallet signs every transaction; Aequum never holds keys or funds, and there is no program to trust.
- **Exact transfers.** Each transaction creates recipients' token accounts if needed (paid by the payer), then sends exact amounts with `TransferChecked` from the payer's own token and USDC accounts.
- **Stale quotes are refused.** Quotes are valid for 2 minutes; after that, Aequum asks you to price again before paying.
- **Costs are shown before signing.** Network fees, the priority fee you pick (Normal, Fast or Turbo), rent for new recipient token accounts and for Jupiter Lock escrows, checked against your SOL.
- **A batch that partly fails is finished without paying anyone twice.** Each transaction is followed until it lands or its blockhash expires (only then can it no longer land). **Pay the unpaid lines** asks the server which lines of the sheet already arrived on chain (successful transactions carrying the sheet's memo, each transfer re-checked, at `/api/paid/<hash>`) and signs only the rest, under the same sheet, within 9 minutes of pricing. Pricing a new sheet that still lists an already-paid recipient is refused until they are removed.
- **Wallets that rewrite transactions** may add instructions, but a signed transaction that lost its memo is never sent. Wallets that can't sign several at once are asked once per transaction.
- **Payments stop before signing** when the payer is short of the token, USDC or SOL, or when a token account is frozen by its issuer.

## How CoinGecko API is used

CoinGecko data sets the rate, the spot check and the live figures. All calls go through the server in [`src/server/coingecko.ts`](src/server/coingecko.ts), so the key never reaches the browser.

| Endpoint | What Aequum uses it for |
|---|---|
| `/coins/solana/contract/{mint}` | Find the coin for a mint, and refuse it unless the coin lists exactly that Solana address (lookalike guard) |
| `/search` and `/coins/list?include_platform=true` | Token search by name or symbol in the app: search results that have a Solana mint, best market-cap rank first (the coin list is fetched once a day) |
| `/coins/{id}/market_chart/range` | Hourly prices over the closed-day window for the 7- or 30-day average |
| `/coins/solana/contract/{mint}/market_chart/range` | Receipts: re-fetch the average, or the 5-minute prices around a spot price, by the mint's address so a sheet can't borrow another coin's prices |
| `/simple/price` | Spot price for the gap check; live ticker prices and 24h change; USDC's price in NGN, EUR and other currencies, for payouts promised in them |
| `/coins/usd-coin/market_chart/range` | Receipts: USDC's prices in that currency within 3 hours of pricing, to check a recorded exchange rate |
| `/coins/{id}/market_chart` | 7-day sparklines on the home page ([`src/server/live.ts`](src/server/live.ts)) |
| `/onchain/networks/solana/tokens/{mint}` | Name and symbol for tokens not listed as coins |
| `/onchain/simple/networks/solana/token_price/{mint}` | Spot price for unlisted tokens |
| `/onchain/networks/solana/tokens/{mint}/pools` and `/onchain/networks/solana/pools/{pool}/ohlcv/day` | Daily closes of the deepest pool, for averages on unlisted tokens |

Every response used for a payout is kept in its rate sheet (endpoint, parameters and time; never the key), and the verifier re-fetches prices by the mint's address (`/coins/solana/contract/{mint}/market_chart/range`) to check the rate still matches. Data provided by [CoinGecko](https://www.coingecko.com) is credited wherever its data is shown.

## How Solana is used

| Feature | Where |
|---|---|
| Wallet connection and signing through Wallet Standard (Phantom, Solflare, Backpack and others) | [`web/main.tsx`](web/main.tsx), [`web/Pay.tsx`](web/Pay.tsx) |
| SPL Token and Token-2022 `TransferChecked`, idempotent associated token accounts, compute budget | [`src/core/tx.ts`](src/core/tx.ts) |
| Memo program: the sheet hash and line range in every payout transaction | [`src/core/tx.ts`](src/core/tx.ts) |
| Jupiter Lock (`LocpQgucEQHbqNABEYvBvwoxCPsSbG91A1QaQhQQqjn`): `create_vesting_escrow_v2` encoded by hand from its on-chain IDL, with a co-signing escrow key per line | [`src/core/vesting.ts`](src/core/vesting.ts) |
| Reading mints for decimals, program, transfer fees, transfer hooks and pausing | [`src/server/chain.ts`](src/server/chain.ts) |
| Reading transactions and token balance changes to verify each line | [`src/server/verify.ts`](src/server/verify.ts) |
| Mainnet simulation of payouts, with no signatures | [`scripts/simulate.ts`](scripts/simulate.ts) |

## Screens

| Home, dark mode | Live receipt | Phone |
|---|---|---|
| ![The home page in dark mode with the live calculator](docs/screenshots/home-dark.jpg) | ![A live receipt with the split and the sheet hash](docs/screenshots/receipt.jpg) | ![The home page on a phone](docs/screenshots/phone.jpg) |

## What has been verified

| Check | How | Result |
|---|---|---|
| Amounts round up, averages use closed days, fees gross up, splits respect the limit, hashes are stable, vesting amounts add up exactly, CSV rows are exact, promises in another currency turn into dollars rounded up | `npm test` ([`test/`](test)) | 102 tests pass |
| Transactions stay under Solana's 1,232-byte limit and name their lines | [`test/tx.test.ts`](test/tx.test.ts) | Up to 8 recipients per transaction, or 4 with USDC splits |
| A live payout executes on mainnet | `npm run simulate` with a public wallet as payer, no signature | Token payout, a payout promised in naira, vested payout (Jupiter Lock, 2 recipients per transaction) and USDC payout all succeed, with the memo logged |
| Tampering is caught | [`test/verify.test.ts`](test/verify.test.ts), [`test/vesting.test.ts`](test/vesting.test.ts): a changed rate, amount or price history, a cancellable lock or a changed schedule fails its check. So does a sheet the payer made up themselves: a lucky window from another week, a made-up spot price, understated token decimals or one recipient listed twice | Caught |
| A failed batch is finished without double payment | [`scripts/e2e/pay_flow.py`](scripts/e2e/pay_flow.py), a UI test with a test wallet and a scripted chain: one transaction lands, one is refused, one never lands; then only lines 9-20 are signed again. `npm run judge` finds every real payout's lines on chain by memo, and simulates a resume of lines 2-3 on mainnet | Only unpaid lines re-sent |
| A frozen payer account is caught before signing | Found in a mainnet simulation, now checked | Caught |
| Real mainnet payouts check out | `npm run judge` reads [`proof/payouts.json`](proof/payouts.json) and the saved sheets in [`proof/sheets`](proof/sheets) | [Direct payout](https://solscan.io/tx/3fW6axnW4XHtnLQW58FbNcCTDaFGGpmbpG2Ks445sahgXyPLu5aQ9m9gX3jRHGrmA1mMzeSkmyp2N3gxHaGHbdgw): 15 checks pass. [Vested payout](https://solscan.io/tx/9pP3jqFErbtmVWPEYMLSDGCeWBBwMrdaURuFRuNGQRNcQtwAa3ffE1dNdn9BnGNp1dax8ZXBX3DiMgsy4F6MegD): 14 checks pass, including the Jupiter Lock escrow's recipient, schedule and deposit. [Naira payout](https://solscan.io/tx/56pmxXZLoZijgpLWTPPsGNKuDre5M1mKVSeHgcERQXYqeaaAqSuHaBbVjpa8nTAp18FnUpec5nZkxrL1R3bdgF5K): ₦200 promised, paid in JUP; 17 checks pass, including the dollar amount recomputed from the naira promise and the NGN rate matching CoinGecko. [PENGUIN payout](https://solscan.io/tx/4QwhqobujiRdn2cqqrByB7B8UyS7hp4mBGN9BxaKrdQsZa4cj2voHkFnbyiXcuG5UKWZeSckhy8KRThrZPvQSjvh): $30 in a thin token at spot, 34,221.67 PENGUIN; 15 checks pass, including the exit cost and the CoinGecko-vs-pool gap |

## Trust model and limits

- **The rate sheet lives on the server.** The chain holds only its hash. If the server lost a sheet, a receipt couldn't be checked from the site, so demo sheets are also kept in [`proof/sheets`](proof). The payer can download the sheet as JSON right after paying, and anyone can from `/api/sheet/<hash>`; `npm run verify -- <signature> --sheet <file>` then checks the payout without this server. Sheets are not stored anywhere else yet.
- **A quote is not a fill.** Jupiter quotes show the market at that moment; a real sale can do better or worse.
- **Spot rates can only be re-checked approximately.** Averages are re-fetched for the mint's address and must match within 0.5%. A spot price can't be re-fetched for its exact second, so the receipt checks that it sits inside CoinGecko's prices for the mint within 15 minutes, widened by 2%. A spot price for a token CoinGecko doesn't list is kept as recorded.
- **The rule judges the rate, not the deal.** If spot is far from the average (as with PENGUIN above), Aequum warns but still uses the rule you picked. It can't stop a payer pricing all three rules and paying the cheapest, so every sheet records what spot, 7-day and 30-day would have paid, and every receipt shows them along with how many other sheets the payer priced in the 10 minutes before.
- **A 7-day average can still be pushed** by someone moving a thin market for days. Aequum warns when spot and the average diverge and shows the exit cost; it doesn't prevent manipulation.
- **If a transaction in a batch fails,** the other lines are paid and have receipts. Finishing it needs a new wallet approval (a new blockhash). It is offered for 9 minutes after pricing, because receipts check payment within 10 minutes; after that, Aequum removes the paid recipients from the list and you price the rest again. The paid-lines lookup reads the payer's last 1,000 transactions and refuses to resume if that doesn't reach back to the sheet.
- **The public endpoints are rate-limited per address** (12 sheets a minute) to protect the CoinGecko and Jupiter quotas.
- **Some tokens are refused:** Token-2022 mints with a transfer hook, non-transferable or paused mints, and mints whose new token accounts start frozen.
- **Not covered:** filing tax and payroll compliance (contracts, KYC, withholding). Aequum exports the records for those; it doesn't do them. This is not financial or tax advice.
- **Vesting needs a standard SPL token** (not Token-2022), and enough tokens per line for every unlock. Recipients claim their unlocked tokens on [lock.jup.ag](https://lock.jup.ag).
- **Funds must sit in the payer's associated token accounts.**
- **The public RPC is rate-limited;** set `SOLANA_RPC_URL` for heavy use. The server retries 429s and 5xx answers a few times, then reports a clear error.
- **One approval needs a wallet that signs several transactions at once** (Wallet Standard wallets do). Others are asked once per transaction. Hardware wallets and mobile wallet apps haven't been tested.
- **The split's last correction can still miss.** If three re-quotes of the batch's token leg stay over your loss limit, the sheet is still offered, with a warning showing the batch's exit cost.
- **Token-2022 permanent delegates aren't flagged.** A mint with one lets its issuer move tokens out of any account, including a recipient's.
- **Rate limits trust the first `X-Forwarded-For` address,** which is right behind a proxy that sets it (Caddy does by default). Don't expose the Node server directly.

## Architecture

```
web/            React app: landing page with a live calculator (/), the payout tool (/app), receipts (/r)
src/core/       shared logic, used by browser and server:
  decimal.ts      exact integer money math
  sheet.ts        rate rules, lines, fees, hashing, memo format
  split.ts        exit-cost ladder and split sizing
  tx.ts           transaction packing (browser signs)
src/server/     Node HTTP server
  coingecko.ts    CoinGecko client (key stays here)
  chain.ts        Solana RPC and Jupiter quotes
  build.ts        builds a rate sheet
  verify.ts       checks a payout against its sheet
  live.ts         live prices and exit quotes for the home page, cached
  main.ts         API, narrow RPC relay, static app
src/cli/        npm run verify
scripts/        npm run simulate, npm run judge
```

## Run it

Needs Node 20 or newer.

```bash
git clone https://github.com/phoenix-2203/aequum && cd aequum
npm ci
cp .env.example .env      # add a CoinGecko API key (a free Demo key works)
npm test                  # 102 tests
npm run judge             # tests + live mainnet simulation, read-only
npm run build && npm start   # http://localhost:8787
```

For development, `npm run dev` runs the server and the Vite dev server together.

Browser tests of the pay flow, CSV upload, token search and recipient view are in [`scripts/e2e`](scripts/e2e) (Python Playwright against a local server on port 8799; the pay-flow test uses a test wallet and a scripted chain, so nothing is signed or sent).

With Docker: `docker build -t aequum . && docker run -p 8787:8787 --env-file .env -v aequum-sheets:/app/data/sheets aequum`. The volume keeps rate sheets, so receipts survive restarts.

| Variable | Meaning |
|---|---|
| `COINGECKO_API_KEY` | Your CoinGecko key. Without one, only listed tokens work and the free keyless limit is hit quickly |
| `COINGECKO_PLAN` | `demo` (free key) or `pro` (Analyst plan and above) |
| `SOLANA_RPC_URL` | Mainnet RPC. Defaults to the public endpoint |
| `PORT` | Server port, default 8787 |

## Roadmap

Plan, not built:

- **Pay a fixed number of tokens.** "Send 1,000 JUP" lines, still recorded at the rule's dollar value with their exit cost, so recipients get the same receipt and tax CSV.
- **Pay from a Squads multisig.** Create the payout as a proposal the team approves, instead of a direct send.
- **Payroll on a schedule.** Save a batch and price it again each month, with one receipt per run.
- **Sheets that outlive this server.** Store each rate sheet on Arweave or on chain, so receipts never depend on aequum.duckdns.org.
- **An API and an agent tool.** Let a DAO's bot or an AI agent price, pay and verify payouts the same way the app does.

## Team

| Member | Role |
|---|---|
| ph0enix ([@phoenix-2203](https://github.com/phoenix-2203)) | Everything: product, code, design, demo |

## Licence

[MIT](LICENSE), © 2026 ph0enix.

Prices: Data provided by [CoinGecko](https://www.coingecko.com). Exit quotes: [Jupiter](https://jup.ag).
