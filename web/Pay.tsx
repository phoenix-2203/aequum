import { useEffect, useMemo, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { centsToUsd, unitsToUi } from "../src/core/decimal";
import { ruleLabel, short, USDC_MINT, type Rule } from "../src/core/sheet";
import { planTransactions, tokenProgram } from "../src/core/tx";
import { buildSheet, parseRecipients, type BuildResult } from "./api";
import { navigate } from "./App";
import { Guilloche, GuillocheBand, LiveDesk, type Live } from "./ui";

const SHEET_TTL_SEC = 120;
const PRESETS = [
  { label: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { label: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { label: "WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { label: "PENGUIN", mint: "8Jx8AAHj86wbQgUTjGuj6GTTL5Ps3cqxKRTvpaJApump" },
];

type Sent = { first: number; last: number; signature: string; status: "sent" | "confirmed" | "failed"; error?: string };

const usd = (cents: string | bigint) => `$${Number(centsToUsd(BigInt(cents))).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const big = (units: bigint, decimals: number) => Number(unitsToUi(units, decimals)).toLocaleString("en-US", { maximumFractionDigits: 6 });

export function Pay({ live }: { live: Live | null }) {
  const { publicKey, signAllTransactions } = useWallet();
  const { setVisible } = useWalletModal();
  const { connection } = useConnection();

  const [mint, setMint] = useState(PRESETS[0].mint);
  const [ruleKey, setRuleKey] = useState<"spot" | "7" | "30">("7");
  const [recipients, setRecipients] = useState("");
  const [split, setSplit] = useState(true);
  const [limitPct, setLimitPct] = useState("2");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BuildResult | null>(null);
  const [shortfalls, setShortfalls] = useState<string[]>([]);
  const [sent, setSent] = useState<Sent[]>([]);
  const [now, setNow] = useState(Date.now());

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  const parsed = useMemo(() => parseRecipients(recipients), [recipients]);
  const rule: Rule = ruleKey === "spot" ? { kind: "spot" } : { kind: "avg", days: Number(ruleKey) as 7 | 30 };
  const age = result ? Math.floor((now - Date.parse(result.sheet.createdAt)) / 1000) : 0;
  const expired = result ? age > SHEET_TTL_SEC : false;

  async function price() {
    setError(null); setResult(null); setSent([]); setShortfalls([]);
    if (!publicKey) return setVisible(true);
    if (parsed.errors.length) return setError(parsed.errors[0]);
    if (!parsed.lines.length) return setError("Add at least one recipient: a wallet address and a dollar amount per line.");
    const limit = Math.round(Number(limitPct) * 100);
    setBusy("Pricing with CoinGecko and quoting exits on Jupiter…");
    try {
      const r = await buildSheet({ payer: publicKey.toBase58(), mint: mint.trim(), rule, exitLimitBps: limit, split, lines: parsed.lines });
      setResult(r);
      setShortfalls(await checkBalances(r));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function checkBalances(r: BuildResult): Promise<string[]> {
    const s = r.sheet;
    const payer = new PublicKey(s.payer);
    const prog = tokenProgram(s);
    const out: string[] = [];
    // Payouts send from the payer's main (associated) token account. A frozen account can't send at all.
    const bal = async (mintAddr: string, p?: PublicKey) => {
      try {
        const a = getAssociatedTokenAddressSync(new PublicKey(mintAddr), payer, false, p);
        const info = await connection.getParsedAccountInfo(a);
        const parsed = (info.value?.data as { parsed?: { info?: { state?: string; tokenAmount?: { amount: string } } } } | undefined)?.parsed?.info;
        if (parsed?.state === "frozen") {
          out.push(`Your ${mintAddr === USDC_MINT ? "USDC" : s.token.symbol} account is frozen by the token's issuer, so it can't send. Pay from another wallet${mintAddr === USDC_MINT ? " or turn off the USDC split" : ""}.`);
          return null;
        }
        return BigInt(parsed?.tokenAmount?.amount ?? "0");
      } catch { return 0n; }
    };
    const haveToken = await bal(s.token.mint, prog);
    if (haveToken !== null && haveToken < BigInt(s.totals.sendUnits))
      out.push(`You hold ${big(haveToken, s.token.decimals)} ${s.token.symbol}; this batch sends ${big(BigInt(s.totals.sendUnits), s.token.decimals)}.`);
    if (BigInt(s.totals.usdcUnits) > 0n) {
      const haveUsdc = await bal(USDC_MINT);
      if (haveUsdc !== null && haveUsdc < BigInt(s.totals.usdcUnits))
        out.push(`You hold ${big(haveUsdc, 6)} USDC; this batch sends ${big(BigInt(s.totals.usdcUnits), 6)}. Turn off the USDC split or add USDC.`);
    }
    // New token accounts cost rent; count the ones that don't exist yet.
    const atas: PublicKey[] = [];
    for (const l of s.lines) {
      const to = new PublicKey(l.recipient);
      if (BigInt(l.sendUnits) > 0n) atas.push(getAssociatedTokenAddressSync(new PublicKey(s.token.mint), to, true, prog));
      if (BigInt(l.usdcUnits) > 0n) atas.push(getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), to, true));
    }
    const infos = await connection.getMultipleAccountsInfo(atas);
    const missing = infos.filter((i) => !i).length;
    const rent = BigInt(await connection.getMinimumBalanceForRentExemption(s.token.program === "token-2022" ? 182 : 165));
    const needLamports = rent * BigInt(missing) + 50_000n * BigInt(Math.ceil(s.lines.length / 4) + 1);
    const sol = BigInt(await connection.getBalance(payer));
    if (sol < needLamports) out.push(`You have ${unitsToUi(sol, 9)} SOL; about ${unitsToUi(needLamports, 9)} SOL is needed for fees and ${missing} new token account(s).`);
    return out;
  }

  async function pay() {
    if (!result || !publicKey || !signAllTransactions) return;
    setError(null);
    if (expired) return setError("The quotes are over two minutes old. Price it again so the payout uses fresh numbers.");
    try {
      setBusy("Checking balances…");
      const sf = await checkBalances(result);
      setShortfalls(sf);
      if (sf.length) return;
      const { blockhash } = await connection.getLatestBlockhash("confirmed");
      const plan = planTransactions(result.sheet, result.hash, blockhash);
      setBusy(`Approve ${plan.length} transaction${plan.length > 1 ? "s" : ""} in your wallet…`);
      const signed = await signAllTransactions(plan.map((p) => p.tx));
      const sentNow: Sent[] = [];
      for (let k = 0; k < signed.length; k++) {
        setBusy(`Sending ${k + 1} of ${signed.length}…`);
        try {
          const signature = await connection.sendRawTransaction(signed[k].serialize(), { maxRetries: 5 });
          sentNow.push({ first: plan[k].first, last: plan[k].last, signature, status: "sent" });
        } catch (e) {
          sentNow.push({ first: plan[k].first, last: plan[k].last, signature: "", status: "failed", error: (e as Error).message });
        }
        setSent([...sentNow]);
      }
      setBusy("Waiting for confirmation…");
      for (let tries = 0; tries < 40 && sentNow.some((s) => s.status === "sent"); tries++) {
        await new Promise((r) => setTimeout(r, 1500));
        const pending = sentNow.filter((s) => s.status === "sent");
        const st = await connection.getSignatureStatuses(pending.map((s) => s.signature));
        st.value.forEach((v, i) => {
          if (!v) return;
          if (v.err) Object.assign(pending[i], { status: "failed", error: JSON.stringify(v.err) });
          else if (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized") pending[i].status = "confirmed";
        });
        setSent([...sentNow]);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const s = result?.sheet;
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">Payouts on Solana, priced by CoinGecko</p>
          <h1>You promised dollars.<br /><em>Pay them in your token, fairly.</em></h1>
          <p className="lede">
            Aequum turns a dollar payout into the right number of tokens under a rule you choose, checks what the recipient would really
            get if they sold, moves what can't be sold cheaply into USDC, and pays everyone in one approval. Every payout carries a receipt that can't be forged.
          </p>
          <div className="row">
            <a className="btn primary" href="#pay">Price a payout</a>
            <a className="btn ghost" href="/r" onClick={(e) => { e.preventDefault(); navigate("/r"); }}>Check a payout</a>
          </div>
        </div>
        <div className="hero-art">
          <Guilloche size={520} rings={5} className="rosette" />
          <LiveDesk live={live} />
        </div>
      </section>

      <section className="steps" aria-label="How it works">
        <div><span className="num">I</span><h3>A fair rate</h3><p>Spot, or the average of whole closed days from CoinGecko, so nobody can pick a lucky hour.</p></div>
        <div><span className="num">II</span><h3>The real exit</h3><p>Live Jupiter quotes show what each payout fetches when sold. Above your limit, the rest goes in USDC.</p></div>
        <div><span className="num">III</span><h3>Paid with proof</h3><p>One approval pays everyone. Each transaction carries the rate sheet's hash, so anyone can recompute it.</p></div>
      </section>

      <section className="card" id="pay">
        <h2><span className="num">I</span> The payout</h2>
        <label>Token you pay in (Solana mint address)</label>
        <div className="row">
          <input className="mono grow" value={mint} onChange={(e) => setMint(e.target.value)} spellCheck={false} />
          {PRESETS.map((p) => (
            <button key={p.mint} className={`chip ${mint === p.mint ? "on" : ""}`} onClick={() => setMint(p.mint)}>{p.label}</button>
          ))}
        </div>

        <label>Price rule</label>
        <div className="seg">
          {([["spot", "Spot now"], ["7", "7-day average"], ["30", "30-day average"]] as const).map(([k, t]) => (
            <button key={k} className={ruleKey === k ? "on" : ""} onClick={() => setRuleKey(k)}>{t}</button>
          ))}
        </div>
        <p className="hint">Averages use whole UTC days that have already closed, so nobody can pick a lucky hour.</p>

        <label>Recipients: one per line, wallet address then dollar amount</label>
        <textarea className="mono" rows={5} value={recipients} onChange={(e) => setRecipients(e.target.value)}
          placeholder={"7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU, 500\n9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM, 1200"} spellCheck={false} />
        {parsed.errors.length > 0 && <p className="bad">{parsed.errors[0]}</p>}

        <div className="row split">
          <label className="check"><input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} /> Pay in USDC whatever would cost more than</label>
          <input className="mono small" value={limitPct} onChange={(e) => setLimitPct(e.target.value)} /> <span>% to sell</span>
        </div>

        <button className="primary" disabled={!!busy} onClick={price}>{publicKey ? "Price it" : "Connect a wallet to price it"}</button>
        {busy && <p className="busy">{busy}</p>}
        {error && <p className="bad">{error}</p>}
      </section>

      {result && s && (
        <section className="card sheet">
          <GuillocheBand />
          <div className="sheet-head">
            <h2><span className="num">II</span> The rate sheet <span className="serial mono">No. {result.hash.slice(0, 8).toUpperCase()}</span></h2>
            <span className={`ttl ${expired ? "bad" : ""}`}>{expired ? "Quotes expired: price it again" : `Quotes valid ${SHEET_TTL_SEC - age}s`}</span>
          </div>
          <div className="facts">
            <div><span>Rate</span><b className="mono">${s.rateUsd}</b><small>per {s.token.symbol}, {ruleLabel(s.rule)}</small></div>
            <div><span>Spot now</span><b className="mono">${s.spot.usd}</b><small>{s.spotGapBps >= 0 ? "+" : ""}{pct(s.spotGapBps)} vs rate</small></div>
            <div><span>Window</span><b className="mono">{s.rule.kind === "spot" ? "now" : `${day(s.window.from)} – ${day(s.window.to - 1)} UTC`}</b><small>{s.series.points.length} CoinGecko prices</small></div>
            <div><span>Sheet</span><b className="mono">{result.hash.slice(0, 12)}…</b><small>sha256, written on chain</small></div>
          </div>

          <h3>What selling the token costs, by size</h3>
          <div className="ladder">
            {result.ladder.map((r) => {
              const v = Number(r.exitCostPct);
              const over = v * 100 > s.exitLimitBps;
              return (
                <div key={r.usd} className="rung">
                  <span className="mono">${Number(r.usd).toLocaleString()}</span>
                  <div className="bar"><i style={{ width: `${Math.min(100, (v / Math.max(s.exitLimitBps / 100, 0.01)) * 50)}%` }} className={over ? "over" : ""} /></div>
                  <span className={`mono ${over ? "bad" : ""}`}>{v.toFixed(2)}%</span>
                </div>
              );
            })}
            <p className="hint">Live Jupiter quotes for selling into USDC, against today's spot price (Data provided by <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">CoinGecko</a>). The dashed line is your {pct(s.exitLimitBps)} limit.</p>
          </div>

          {result.warnings.length > 0 && <ul className="warn">{result.warnings.map((w, i) => <li key={i}>{w.message}</li>)}</ul>}

          <table>
            <thead>
              <tr><th>Recipient</th><th>Promised</th><th>In {s.token.symbol}</th><th>In USDC</th><th>Exit cost</th><th>Worth if sold now</th></tr>
            </thead>
            <tbody>
              {s.lines.map((l) => {
                const soldNow = l.quote ? BigInt(l.quote.outUsdcUnits) / 10_000n + BigInt(l.usdcCents) : BigInt(l.usdcCents);
                return (
                  <tr key={l.recipient}>
                    <td className="mono">{short(l.recipient)}</td>
                    <td className="mono">{usd(l.usdCents)}</td>
                    <td className="mono">{BigInt(l.tokenUnits) > 0n ? <>{Number(unitsToUi(BigInt(l.tokenUnits), s.token.decimals)).toLocaleString(undefined, { maximumFractionDigits: 4 })}<small> ({usd(l.tokenCents)})</small></> : "—"}</td>
                    <td className="mono">{BigInt(l.usdcCents) > 0n ? usd(l.usdcCents) : "—"}</td>
                    <td className="mono">{l.quote ? pct(l.quote.exitCostBps) : "—"}</td>
                    <td className="mono">{usd(soldNow)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr><td>Total</td><td className="mono">{usd(s.totals.usdCents)}</td><td className="mono">{Number(unitsToUi(BigInt(s.totals.tokenUnits), s.token.decimals)).toLocaleString(undefined, { maximumFractionDigits: 4 })}</td><td className="mono">{BigInt(s.totals.usdcUnits) > 0n ? `$${unitsToUi(BigInt(s.totals.usdcUnits), 6)}` : "—"}</td><td /><td /></tr>
            </tfoot>
          </table>
          {s.token.transferFee && <p className="hint">{s.token.symbol} charges a transfer fee; Aequum sends {unitsToUi(BigInt(s.totals.sendUnits), s.token.decimals)} so recipients net the amounts above.</p>}
          <p className="hint">"Worth if sold now" is what the payout would fetch today, including any gap between spot and the rule's rate. Prices: Data provided by <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">CoinGecko</a>.</p>

          {shortfalls.length > 0 && <ul className="warn bad">{shortfalls.map((m, i) => <li key={i}>{m}</li>)}</ul>}
          <button className="primary" disabled={!!busy || expired || sent.length > 0} onClick={pay}>
            Pay {s.lines.length} recipient{s.lines.length > 1 ? "s" : ""}
          </button>
          {busy && <p className="busy">{busy}</p>}
        </section>
      )}

      {sent.length > 0 && (
        <section className="card">
          <h2><span className="num">III</span> Paid</h2>
          <ul className="sent">
            {sent.map((t, i) => (
              <li key={i}>
                <span>Lines {t.first}–{t.last}</span>
                <span className={t.status === "failed" ? "bad" : t.status === "confirmed" ? "good" : ""}>{t.status}{t.error ? `: ${t.error}` : ""}</span>
                {t.signature && <>
                  <a href={`https://solscan.io/tx/${t.signature}`} target="_blank" rel="noreferrer">Solscan</a>
                  <a href={`/r/${t.signature}`} onClick={(e) => { e.preventDefault(); navigate(`/r/${t.signature}`); }}>Receipt</a>
                </>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
