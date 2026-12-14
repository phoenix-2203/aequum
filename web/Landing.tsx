import { useEffect, useMemo, useState } from "react";
import { navigate } from "./App";
import { CountUp, Icon, TOKEN_COLORS, Tween, usd, useReveal, type Live } from "./ui";
import { LiveCurve, useCurveFacts } from "./LiveCurve";
import { LiveReceipt } from "./LiveReceipt";

interface Estimate { symbol: string; usd: number; price: number; tokens: number; soldFor: number; lossPct: number; costPct: number; gapPct: number; safeUsd: number; limitPct: number; at: string }
const CALC_TOKENS = ["JUP", "BONK", "WIF", "AGENC", "PENGUIN"];
const ago = (iso: string) => { const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000)); return s < 90 ? `${s}s ago` : `${Math.round(s / 60)} min ago`; };
const go = (path: string) => (e: React.MouseEvent) => { e.preventDefault(); navigate(path); };

function Calculator() {
  const [token, setToken] = useState("PENGUIN");
  const [amount, setAmount] = useState("5000");
  const [est, setEst] = useState<Estimate | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const value = Number(amount.replace(/,/g, ""));

  useEffect(() => {
    if (!(value >= 1 && value <= 1_000_000)) { setErr("Enter an amount from $1 to $1,000,000"); return; }
    setErr(null);
    const t = setTimeout(() => {
      setBusy(true);
      fetch(`/api/estimate?token=${token}&usd=${value}`).then((r) => r.json())
        .then((j) => { if (j.error) setErr(j.error); else setEst(j); })
        .catch(() => setErr("Couldn't reach the quote service. Try again."))
        .finally(() => setBusy(false));
    }, 450);
    return () => clearTimeout(t);
  }, [token, value]);

  const shown = est && est.symbol === token ? est : null;
  const lost = shown ? shown.usd - shown.soldFor : 0;
  const tokenPart = shown ? Math.min(shown.usd, shown.safeUsd) : 0;
  const usdcPart = shown ? shown.usd - tokenPart : 0;

  return (
    <div className="calc" aria-live="polite">
      <div className="calc-top">
        <span className="tag"><i className="dot" /> Live quote</span>
        <span className="muted mono" style={{ fontSize: 12 }}>{busy ? "quoting…" : shown ? `quoted ${ago(shown.at)}` : ""}</span>
      </div>
      <div className="calc-chips" role="group" aria-label="Token">
        {CALC_TOKENS.map((t) => <button key={t} className={`chip ${token === t ? "on" : ""}`} onClick={() => setToken(t)}>{t}</button>)}
      </div>
      <div className="calc-row">
        <label htmlFor="calc-amt">You promise</label>
        <div className="calc-amt"><span>$</span><input id="calc-amt" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, ""))} /></div>
      </div>
      <div className="calc-row">
        <label>They receive</label>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="calc-big">{shown ? <Tween value={shown.tokens} format={(n) => n.toLocaleString("en-US", { maximumFractionDigits: n > 1000 ? 0 : 2 })} /> : "—"}</span>
          <span className="calc-sym">{token}</span>
        </div>
      </div>
      <div className="calc-lines">
        <div><span className="k">Rate (CoinGecko spot)</span><span className="mono">{shown ? `$${shown.price < 0.01 ? shown.price.toPrecision(4) : shown.price.toFixed(4)}` : "—"}</span></div>
        <div><span className="k">If they sell it all now</span><b className="mono">{shown ? <Tween value={shown.soldFor} format={(n) => usd(n)} /> : "—"}</b></div>
        <div><span className="k">Hidden cost of selling</span><b className={`mono ${shown && shown.lossPct >= 2 ? "bad" : "good"}`}>{shown ? `−${usd(lost)} · ${shown.lossPct.toFixed(2)}%` : "—"}</b></div>
        {shown && Math.abs(shown.gapPct) >= 0.5 && <div><span className="k">of which CoinGecko vs pool price</span><span className="mono">{shown.gapPct > 0 ? "+" : ""}{shown.gapPct.toFixed(2)}%</span></div>}
      </div>
      {shown && (
        <div className="calc-plan">
          <p><b className="plan-k">Aequum's plan</b> at a {shown.limitPct}% limit: {usdcPart > 0.004
            ? <>pay <b>{usd(tokenPart)}</b> in {token} and <b>{usd(usdcPart)}</b> in USDC.</>
            : <>pay all <b>{usd(tokenPart)}</b> in {token}. Selling it costs less than {shown.limitPct}%.</>}</p>
          <div className="split-bar" aria-hidden><i className="tok" style={{ width: `${(tokenPart / shown.usd) * 100}%` }} /><i className="usd" style={{ width: `${(usdcPart / shown.usd) * 100}%` }} /></div>
        </div>
      )}
      {err && <p className="msg err">{err}</p>}
      <a className="btn btn-primary" href={`/app?token=${token}&usd=${value || ""}&rule=spot`} onClick={go(`/app?token=${token}&usd=${value || ""}&rule=spot`)}>Price this payout <Icon name="arrow" size={18} /></a>
      <div className="calc-foot"><span>Sale: live Jupiter quote into USDC</span><span>Prices: Data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a></span></div>
    </div>
  );
}

function ProblemTable({ live }: { live: Live | null }) {
  const rows = useMemo(() => (live?.tokens.filter((t) => t.exit) ?? []).sort((a, b) => b.exit!.costPct - a.exit!.costPct), [live]);
  const max = Math.max(1, ...rows.map((r) => r.exit!.usd - r.exit!.soldFor));
  return (
    <div className="live-table">
      <table>
        <thead><tr><th>Token</th><th>Price</th><th>$5,000 sells for</th><th>Lost to selling</th><th style={{ width: "26%" }} aria-label="Loss bar" /></tr></thead>
        <tbody>
          {!rows.length && <tr><td colSpan={5} className="muted">Fetching live quotes…</td></tr>}
          {rows.map((t) => {
            const lost = t.exit!.usd - t.exit!.soldFor;
            return (
              <tr key={t.symbol}>
                <td><div className="tok-cell"><span className="tok-badge" style={{ background: TOKEN_COLORS[t.symbol] ?? "var(--primary)" }}>{t.symbol.slice(0, 2)}</span><b>{t.symbol}</b></div></td>
                <td className="mono">${t.price < 0.01 ? t.price.toPrecision(4) : t.price.toFixed(4)}</td>
                <td className="mono"><b><Tween value={t.exit!.soldFor} format={(n) => usd(n)} /></b></td>
                <td className={`mono ${t.exit!.costPct >= 2 ? "bad" : ""}`}>−{usd(lost)} <span className="muted">({t.exit!.costPct.toFixed(2)}%)</span></td>
                <td><div className="lostbar" style={{ width: `${(lost / max) * 100}%` }} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="table-foot">
        <span>{rows[0] ? `Quoted ${ago(rows[0].exit!.at)}, refreshed every few minutes.` : ""}</span>
        <span>Prices: Data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a> · Sales: Jupiter quotes into USDC</span>
      </div>
    </div>
  );
}

function Insight() {
  const f = useCurveFacts();
  return (
    <aside className="insight">
      <span className="kicker mono">Right now</span>
      <div className="big">{f ? `${f.big.toFixed(0)}%` : "…"}</div>
      <p>is what a recipient loses selling a <b>$50,000</b> payout in PENGUIN, a CoinGecko-listed token with a thin pool.</p>
      <div className="vs">
        <div><small>$10,000 in PENGUIN</small><b className="mono bad">{f ? `−${f.thin.toFixed(1)}%` : "…"}</b></div>
        <div><small>$10,000 in JUP</small><b className="mono good">{f ? (f.liquid < 0.01 ? "<0.01%" : `−${f.liquid.toFixed(2)}%`) : "…"}</b></div>
      </div>
      <p className="small">Same promise, very different pay. Aequum measures this before you send anything.</p>
    </aside>
  );
}

function Head({ n, label, title, children }: { n: string; label: string; title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="reveal sec-head">
      <div className="sec-num mono"><span>§ {n}</span><span>{label}</span></div>
      <div><h2>{title}</h2>{children && <p>{children}</p>}</div>
    </div>
  );
}

function Strip({ live }: { live: Live | null }) {
  const f = useCurveFacts();
  // Same cached quote as the calculator's default ($5,000 in PENGUIN), so the two figures always agree.
  const [p, setP] = useState<Estimate | null>(null);
  useEffect(() => { fetch("/api/estimate?token=PENGUIN&usd=5000").then((r) => r.json()).then((j) => { if (!j.error) setP(j); }).catch(() => {}); }, [live]);
  return (
    <div className="strip">
      <div><b>{f ? `${f.big.toFixed(0)}%` : "…"}</b><span>lost selling a $50,000 PENGUIN payout today</span></div>
      <div><b>{p ? usd(p.soldFor, 0) : "…"}</b><span>what a $5,000 PENGUIN payout really sells for</span></div>
      <div><b>1</b><span>approval pays every recipient</span></div>
      <div><b>0</b><span>keys or funds held by Aequum</span></div>
    </div>
  );
}

const FACTS = [
  { big: "USD → DOT", text: "KodaDot sets contributor rewards in dollars and pays them in its own token.", href: "https://github.com/kodadot/nft-gallery/blob/main/REWARDS.md", src: "KodaDot rewards" },
  { big: "10%", text: "Hummingbot pays bounties in its HBOT token by default, and charges a 10% fee to take USDC instead.", href: "https://hummingbot.org/blog/launching-usdc-payouts-for-bounty-recipients/", src: "Hummingbot blog" },
  { big: "30 days", text: "NEAR's Community Fund prices in USD, asks for the rate in each proposal, and suggests a 30-day average.", href: "https://gov.near.org/t/community-fund-processes-usd-pricing/5489/", src: "NEAR governance forum" },
  { big: "85%", text: "of one DAO's native-token contributor payments, across five payout days Hedgey tracked in 2022, were sold almost at once, moving prices about 6% within 48 hours.", href: "https://hedgey.mirror.xyz/5p1brRD9_JRLheP0hn1BI99w1hl2puSOgKm8-zxCtLA", src: "Hedgey research, 2022" },
];

const STEPS = [
  { t: "A fair rate", p: "Spot, or the average of whole UTC days that have already closed, so nobody picks a lucky hour.", s: "CoinGecko prices" },
  { t: "The real exit", p: "Live quotes at five sizes show what each payout fetches when the recipient sells.", s: "Jupiter quotes" },
  { t: "A smart split", p: "Your token up to a loss limit measured on the whole batch, since recipients sell into the same pool; the rest in USDC.", s: "Your limit, default 2%" },
  { t: "One approval", p: "Everyone is paid in as few transactions as fit, signed once in your wallet.", s: "Solana, SPL and Token-2022" },
  { t: "A receipt", p: "Each transaction carries the rate sheet's hash, so anyone can recompute every number.", s: "Memo + sha256" },
];

const WHO = [
  { ic: "vault", t: "Grant programs and DAOs", p: "Grants approved in dollars, paid from a treasury that holds your token.", ex: "A $10,000 grant paid in your token at a 30-day average, with a receipt for the forum." },
  { ic: "gift", t: "Bounty sponsors", p: "Rewards listed in dollars and paid in your own token to winners around the world.", ex: "Five winners paid in one approval, each with their own receipt link." },
  { ic: "users", t: "Teams paying contributors", p: "Monthly pay promised in dollars, part of it in your token for alignment.", ex: "The safe part in your token vesting over six months, the rest in USDC today." },
  { ic: "megaphone", t: "Projects paying creators", p: "Creators and partners paid in a token that may be thin and volatile.", ex: "See before you pay that a $5,000 payout would only fetch $4,700." },
  { ic: "receipt", t: "Treasury and finance leads", p: "Every payout needs a rate you can defend to your community or your auditor.", ex: "One link shows the rule, the prices behind it and the transfers on chain." },
  { ic: "shield", t: "Recipients", p: "Check that what you were paid matches what you were promised.", ex: "Paste the transaction and get the rate, the amounts and the transfers checked." },
];

type Cell = [kind: "yes" | "no" | "part", text: string];
const COMPARE: { row: string; hand: Cell; payroll: Cell; us: Cell }[] = [
  { row: "Pays a dollar amount in a long-tail token", hand: ["yes", "At whatever rate"], payroll: ["part", "Mostly stablecoins"], us: ["yes", "Any CoinGecko-priced token"] },
  { row: "A rate rule anyone can recompute", hand: ["no", "Picked on the day"], payroll: ["part", "Not for long-tail tokens"], us: ["yes", "Hashed into the memo"] },
  { row: "Cost of selling checked before paying", hand: ["no", "Found out later"], payroll: ["no", "Not checked"], us: ["yes", "Live quote per payout"] },
  { row: "Unsellable part moved to USDC", hand: ["no", "All or nothing"], payroll: ["no", "Not offered"], us: ["yes", "Up to your limit"] },
  { row: "Everyone paid in one approval", hand: ["no", "One transfer at a time"], payroll: ["yes", "Batch payments"], us: ["yes", "Packed transactions"] },
  { row: "Receipt a recipient can verify", hand: ["no", "Screenshots"], payroll: ["part", "Platform records"], us: ["yes", "On chain, recomputable"] },
  { row: "Vesting", hand: ["no", "Not covered"], payroll: ["part", "Some, often paid"], us: ["yes", "Jupiter Lock, no fee, can't be cancelled"] },
  { row: "Records for tax and accounting", hand: ["no", "Spreadsheets by hand"], payroll: ["yes", "Built in"], us: ["yes", "CSV per payout, Awaken Tax format"] },
  { row: "Payroll compliance (contracts, KYC, filings)", hand: ["no", "Not covered"], payroll: ["yes", "Often included"], us: ["part", "Out of scope: use alongside your payroll tool"] },
];
const mark = ([k, t]: Cell) => <span className={k}><Icon name={k === "yes" ? "check" : k === "no" ? "x" : "minus"} size={18} />{t}</span>;

const FAQ = [
  ["Does Aequum hold my funds or keys?", "No. Pricing signs nothing. When you pay, your own wallet signs every transaction, and tokens move straight from your accounts to the recipients. There is no program or vault in between."],
  ["Which tokens can I pay in?", "Any SPL or Token-2022 token that CoinGecko prices. Token-2022 transfer fees are grossed up so recipients still get the full amount. Tokens with a transfer hook, non-transferable or paused tokens, and tokens whose new accounts start frozen, are refused."],
  ["How is the rate chosen?", "You pick the rule: spot, or the average of the last 7 or 30 whole UTC days from CoinGecko. Averages only use days that have already closed, so the payer can't pick a lucky hour. If spot is more than 10% from the average, Aequum warns you."],
  ["What is the exit cost?", "What selling a payout of that size costs, from a live Jupiter quote, measured against the pool's own price (a ~$10 reference sale). Separately, Aequum shows how far CoinGecko's spot price sits from what the pool pays: recipients feel that gap even on a small sale, but it isn't a cost of size, so it's shown as a warning rather than moved to USDC. A quote is a snapshot of the market, not a guaranteed fill."],
  ["Why pay part of it in USDC?", "Because a thin market can't absorb a big sale. Aequum measures the cost of selling the whole batch at once, because recipients who sell on the same day sell into the same pool. It pays in your token up to the loss limit you set, by default 2%, shared equally across recipients, and the rest in USDC. You can turn the split off."],
  ["How does a recipient check a payout?", "Every payout transaction has a memo with the rate sheet's hash. On the Check a payout page, or with npm run verify, anyone can recompute the rate, every amount and every transfer, and re-fetch the prices from CoinGecko."],
  ["What does it cost?", "Aequum charges nothing. You pay Solana network fees, and about 0.00075 SOL of rent for each recipient token account that doesn't exist yet."],
  ["Can a payout vest?", "Yes. Tick 'Vest the token part' and choose a cliff and a schedule. Each recipient's tokens go into a Jupiter Lock escrow that unlocks on that schedule; nobody, including you, can cancel it or redirect it. Jupiter Lock is free and audited; the escrow costs about 0.002 SOL of rent per recipient. The schedule is hashed into the rate sheet, and the receipt checks it on chain."],
  ["Does it help with tax and accounting?", "Aequum gives you the records: after paying, and from any receipt, download a CSV with every line's dollar amount, rate, tokens, USDC and transaction, plus a version in Awaken Tax's import layout. Receipts also save as PDF. Aequum doesn't file taxes or handle payroll compliance; use it alongside your accountant or payroll provider."],
  ["Is this financial advice?", "No. Aequum makes the rate, the exit and the transfers transparent so you can decide."],
] as const;

export function Landing({ live }: { live: Live | null }) {
  useReveal(live ? 1 : 0);
  return (
    <>
      <section className="hero">
        <div className="hero-glow" aria-hidden />
        <div className="wrap hero-in">
          <div>
            <span className="kicker mono">Payouts on Solana · priced by CoinGecko</span>
            <h1>Promised in dollars, paid in tokens, <em>fairly.</em></h1>
            <p className="lede">
              When a bounty, grant or salary is promised in dollars and paid in your token, <b>the rate is a guess and the recipient takes the hidden cost of selling.</b> Aequum
              sets the rate from CoinGecko data, checks the real exit, pays what can't be sold cheaply in USDC, and pays everyone in one approval.
            </p>
            <div className="row">
              <a className="btn btn-primary" href="/app" onClick={go("/app")}>Price a payout <Icon name="arrow" size={18} /></a>
              <a className="btn btn-ghost" href="#problem">See the live numbers</a>
            </div>
            <div className="trust mono">
              <span>Live on Solana mainnet</span>
              <span>No custody</span>
              <span>93 tests · open source</span>
            </div>
          </div>
          <Calculator />
        </div>
        <div className="wrap"><Strip live={live} /></div>
      </section>

      <section id="problem">
        <div className="wrap">
          <Head n="01" label="The problem" title={<>A $5,000 token payout is <em>rarely</em> worth $5,000.</>}>
            Selling a payout moves the price, and the thinner the market, the bigger the hidden cut. Every number below is a live quote.
          </Head>
          <div className="reveal curve-grid">
            <figure className="fig"><LiveCurve /><figcaption className="mono">Fig. 1 · Cost of selling a payout at once, by size</figcaption></figure>
            <Insight />
          </div>
          <div className="reveal">
            <h3 className="sub-h mono">Fig. 2 · What $5,000 of each token sells for right now</h3>
            <ProblemTable live={live} />
          </div>
          <div className="reveal">
            <h3 className="sub-h mono">On the record</h3>
            <div className="facts">
              {FACTS.map((f) => (
                <div key={f.big} className="fact">
                  <div className="big">{f.big}</div>
                  <p>{f.text}</p>
                  <a href={f.href} target="_blank" rel="noreferrer" className="mono">{f.src} ↗</a>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section id="how" className="paper-2">
        <div className="wrap">
          <Head n="02" label="How it works" title={<>From a dollar promise to a payout <em>anyone can check.</em></>}>
            Five steps, all on real data. Nothing is estimated where it can be measured.
          </Head>
          <div className="how-live">
            <div className="reveal"><LiveReceipt /></div>
            <ol className="reveal steps-list">
              {STEPS.map((st, i) => (
                <li key={st.t}>
                  <span className="num">{String(i + 1).padStart(2, "0")}</span>
                  <div><h3>{st.t}</h3><p>{st.p}</p></div>
                  <span className="src mono">{st.s}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      <section id="use">
        <div className="wrap">
          <Head n="03" label="How to use it" title={<>Three steps, <em>about a minute.</em></>} />
          <div className="reveal howto">
            <div className="howto-col">
              <span className="num">1</span>
              <h3>Paste who you owe</h3>
              <p>Connect your wallet, choose the token and the price rule, and paste one line per recipient: wallet address, dollar amount.</p>
              <div className="mini mono"><div>7xKX…gAsU, 500</div><div>9WzD…AWWM, 1200</div><div>HCpG…qXJB, 12000</div></div>
            </div>
            <div className="howto-col">
              <span className="num">2</span>
              <h3>Review the rate sheet</h3>
              <p>See the rate, the prices behind it, the exit cost for every payout and the split, before you sign anything.</p>
              <div className="mini">
                <div className="mini-row"><span>7-day average</span><b className="mono">$0.000478</b></div>
                <div className="mini-row"><span>Exit cost, $12,000</span><b className="mono bad">26.1%</b></div>
                <div className="mini-row"><span>Plan</span><b className="mono">$668 token + $11,332 USDC</b></div>
              </div>
            </div>
            <div className="howto-col">
              <span className="num">3</span>
              <h3>Approve once, share receipts</h3>
              <p>Sign once. Each recipient gets a receipt link that recomputes the rate and the amounts from the chain and CoinGecko.</p>
              <div className="mini">
                <div className="mini-row"><span className="good">✓ Sheet matches the hash on chain</span></div>
                <div className="mini-row"><span className="good">✓ Rate recomputes from the prices</span></div>
                <div className="mini-row"><span className="good">✓ Every line received in full</span></div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="who" className="paper-2">
        <div className="wrap">
          <Head n="04" label="Who it's for" title={<>Anyone who promises dollars and <em>pays in a token.</em></>} />
          <ul className="reveal index">
            {WHO.map((w, i) => (
              <li key={w.t}>
                <span className="mono idx">{String.fromCharCode(65 + i)}</span>
                <h3>{w.t}</h3>
                <p>{w.p}</p>
                <p className="ex"><span className="mono">e.g.</span> {w.ex}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section id="compare">
        <div className="wrap">
          <Head n="05" label="Why Aequum" title={<>What changes when the rate and the exit are <em>measured.</em></>}>
            Compared with picking a rate by hand, and with payroll tools built around stablecoins.
          </Head>
          <div className="reveal compare">
            <table>
              <thead><tr><th /><th>Rate picked by hand</th><th>Stablecoin payroll tools</th><th className="us">Aequum</th></tr></thead>
              <tbody>
                {COMPARE.map((c) => <tr key={c.row}><td>{c.row}</td><td>{mark(c.hand)}</td><td>{mark(c.payroll)}</td><td className="us">{mark(c.us)}</td></tr>)}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section id="proof" className="ink">
        <div className="wrap">
          <Head n="06" label="Proof, not promises" title={<>Every claim here can be checked in <em>one command.</em></>}>
            The checks are read-only and need no wallet or keys. Run them yourself from the open-source repo.
          </Head>
          <div className="reveal ledger-nums">
            <div><b><CountUp to={93} /></b><h3>Tests pass</h3><p>Rounding, closed-day averages, fee gross-up, batch-wide split limits, vesting, packing, hashing, CSV.</p></div>
            <div><b><CountUp to={3} />/3</b><h3>Mainnet simulations</h3><p>A token payout, a vested payout and a USDC payout execute on mainnet, memo included.</p></div>
            <div><b><CountUp to={9} />/9</b><h3>Tampering cases caught</h3><p>A changed rate, amount, price history or schedule, a cancellable lock, a lucky window, a made-up spot price, wrong decimals or a repeated recipient fails its check.</p></div>
            <div><b>0</b><h3>Keys or funds held</h3><p>Your wallet signs every transfer. There's no program to trust.</p></div>
          </div>
          <div className="reveal proof">
            <div className="terminal" aria-label="Judge check output">
              <div><span className="p">$</span> npm run judge</div>
              <div className="ok">✓ Unit tests pass</div>
              <div className="dim">  93 tests</div>
              <div className="ok">✓ A live payout executes on mainnet (simulated, no signature)</div>
              <div className="dim">  token: OK · 734 bytes | vested: OK · 1075 bytes | USDC: OK · 1007 bytes</div>
              <div className="ok">All checks passed</div>
              <div className="dim">Prices: Data provided by CoinGecko</div>
            </div>
            <div className="proof-side">
              <p>Every payout transaction carries the rate sheet's hash in its memo. Paste a transaction into Check a payout and the rate, every amount and every transfer are recomputed from the chain and CoinGecko.</p>
              <div className="row">
                <a className="btn btn-primary" href="/r" onClick={go("/r")}><Icon name="receipt" size={17} /> Check a payout</a>
                <a className="btn btn-ghost" href="https://github.com/phoenix-2203/aequum" target="_blank" rel="noreferrer"><Icon name="github" size={17} /> Source</a>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="faq">
        <div className="wrap faq-grid">
          <Head n="07" label="Questions" title={<>Good to <em>know.</em></>} />
          <div className="reveal faq">
            {FAQ.map(([q, a]) => <details key={q}><summary>{q}</summary><p>{a}</p></details>)}
          </div>
        </div>
      </section>

      <section className="cta">
        <div className="wrap cta-in">
          <h2>Price your next payout in <em>ten seconds.</em></h2>
          <div>
            <p>Connect a wallet, paste who you owe, and see the rate, the exit and the split before you sign anything.</p>
            <div className="row">
              <a className="btn btn-ink" href="/app" onClick={go("/app")}>Open the app <Icon name="arrow" size={18} /></a>
              <a className="btn btn-line" href="https://github.com/phoenix-2203/aequum" target="_blank" rel="noreferrer">View source</a>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
