import { useEffect, useMemo, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { centsToUsd, unitsToUi } from "../src/core/decimal";
import { ruleLabel, short, USDC_MINT, type Rule } from "../src/core/sheet";
import { planTransactions, tokenProgram } from "../src/core/tx";
import { awakenCsv, plainCsv } from "../src/core/csv";
import { describe } from "../src/core/vesting";
import { buildSheet, parseRecipients, type BuildResult } from "./api";
import { navigate } from "./App";
import { Icon, download } from "./ui";

const SHEET_TTL_SEC = 120;
/** Payer used for previews priced without a wallet. A preview sheet can never be paid. */
const PREVIEW_PAYER = "11111111111111111111111111111111";

const PRESETS = [
  { label: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { label: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { label: "WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { label: "AGENC", mint: "5yC9BM8KUsJTPbWPLfA2N8qH1s9V8DQ3Vcw1G6Jdpump" },
  { label: "PENGUIN", mint: "8Jx8AAHj86wbQgUTjGuj6GTTL5Ps3cqxKRTvpaJApump" },
];

type Sent = { first: number; last: number; signature: string; status: "sent" | "confirmed" | "failed"; error?: string };

const usd = (cents: string | bigint) => `$${Number(centsToUsd(BigInt(cents))).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const big = (units: bigint, decimals: number) => Number(unitsToUi(units, decimals)).toLocaleString("en-US", { maximumFractionDigits: 6 });

export function Pay() {
  const { publicKey, signAllTransactions } = useWallet();
  const { setVisible } = useWalletModal();
  const { connection } = useConnection();

  const qs = new URLSearchParams(location.search);
  const preset = PRESETS.find((p) => p.label === (qs.get("token") ?? "").toUpperCase());
  const [mint, setMint] = useState(preset?.mint ?? PRESETS[0].mint);
  const [ruleKey, setRuleKey] = useState<"spot" | "7" | "30">("7");
  const fromCalc = Number(qs.get("usd")) > 0 ? Number(qs.get("usd")) : null;
  const [recipients, setRecipients] = useState("");
  const [split, setSplit] = useState(true);
  const [vest, setVest] = useState(false);
  const [cliffDays, setCliffDays] = useState(30);
  const [durationDays, setDurationDays] = useState(180);
  const [frequencyDays, setFrequencyDays] = useState(30);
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
    if (parsed.errors.length) return setError(parsed.errors[0]);
    if (!parsed.lines.length) return setError("Add at least one recipient: a wallet address and a dollar amount per line.");
    const limit = Math.round(Number(limitPct) * 100);
    setBusy("Pricing with CoinGecko and quoting exits on Jupiter…");
    try {
      // Without a wallet, price a preview with a placeholder payer: pricing signs nothing and needs no wallet.
      const r = await buildSheet({ payer: publicKey ? publicKey.toBase58() : PREVIEW_PAYER, mint: mint.trim(), rule, exitLimitBps: limit, split, lines: parsed.lines, vesting: vest ? { cliffDays, durationDays, frequencyDays } : null });
      setResult(r);
      if (publicKey) setShortfalls(await checkBalances(r));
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
      // Vesting escrows are named by fresh keys that co-sign after the wallet; the message is unchanged.
      signed.forEach((t, k) => { if (plan[k].signers.length) t.sign(plan[k].signers); });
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
    <div className="wrap">
      <div className="page-head">
        <span className="eyebrow">Price a payout</span>
        <h1>Pay what you promised.</h1>
        <p>Choose a token and a price rule, paste who you owe in dollars, and see the rate, the real exit and the split before you sign anything. Pricing signs nothing.</p>
      </div>

      <section className="card panel" style={{ padding: undefined }}>
        <h2><span className="step-n">1</span> The payout</h2>
        <label className="field" htmlFor="mint">Token you pay in</label>
        <div className="row">
          {PRESETS.map((p) => (
            <button key={p.mint} className={`chip ${mint === p.mint ? "on" : ""}`} onClick={() => setMint(p.mint)}>{p.label}</button>
          ))}
        </div>
        <input id="mint" className="input mono" style={{ marginTop: 10 }} value={mint} onChange={(e) => setMint(e.target.value)} spellCheck={false} aria-label="Token mint address" />
        <p className="hint">Any Solana token CoinGecko prices: pick one above or paste its mint address.</p>

        <label className="field">Price rule</label>
        <div className="row" role="group" aria-label="Price rule">
          {([["spot", "Spot now"], ["7", "7-day average"], ["30", "30-day average"]] as const).map(([k, t]) => (
            <button key={k} className={`chip ${ruleKey === k ? "on" : ""}`} onClick={() => setRuleKey(k)}>{t}</button>
          ))}
        </div>
        <p className="hint">Averages use whole UTC days that have already closed, so nobody can pick a lucky hour.</p>

        <label className="field" htmlFor="recips">Recipients: one per line, wallet address then dollar amount</label>
        <textarea id="recips" className="input" rows={5} value={recipients} onChange={(e) => setRecipients(e.target.value)}
          placeholder={`7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU, ${fromCalc ?? 500}\n9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM, 1200`} spellCheck={false} />
        {fromCalc && !recipients && <p className="hint">From the calculator: ${fromCalc.toLocaleString()} in {PRESETS.find((p) => p.mint === mint)?.label ?? "your token"}. Add the wallet you owe it to.</p>}
        {parsed.errors.length > 0 && <p className="msg err">{parsed.errors[0]}</p>}

        <div className="checkline">
          <input id="split" type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />
          <label htmlFor="split">Pay in USDC whatever would cost more than</label>
          <input className="input small mono" value={limitPct} onChange={(e) => setLimitPct(e.target.value)} aria-label="Loss limit in percent" />
          <span>% to sell</span>
        </div>

        <div className="checkline">
          <input id="vest" type="checkbox" checked={vest} onChange={(e) => setVest(e.target.checked)} />
          <label htmlFor="vest">Vest the token part in <a href="https://lock.jup.ag" target="_blank" rel="noreferrer">Jupiter Lock</a> instead of sending it now</label>
        </div>
        {vest && (
          <div className="vest-opts">
            <label>Cliff
              <select className="input" value={cliffDays} onChange={(e) => setCliffDays(Number(e.target.value))}>
                <option value={0}>None</option><option value={30}>30 days</option><option value={90}>90 days</option><option value={180}>180 days</option>
              </select>
            </label>
            <label>Then unlock over
              <select className="input" value={durationDays} onChange={(e) => setDurationDays(Number(e.target.value))}>
                <option value={30}>30 days</option><option value={90}>90 days</option><option value={180}>180 days</option><option value={365}>365 days</option>
              </select>
            </label>
            <label>Unlocks
              <select className="input" value={frequencyDays} onChange={(e) => setFrequencyDays(Number(e.target.value))}>
                <option value={30}>Every 30 days</option><option value={1}>Daily</option>
              </select>
            </label>
            <p className="hint" style={{ gridColumn: "1 / -1" }}>Each recipient gets an escrow they claim from as it unlocks. Nobody, including you, can cancel it or redirect it. Jupiter Lock charges no fee; the escrow costs about 0.002 SOL of rent per recipient. USDC parts are still paid at once.</p>
          </div>
        )}

        <div className="row" style={{ marginTop: 22 }}>
          <button className="btn btn-primary" disabled={!!busy} onClick={price}>Price it <Icon name="arrow" size={18} /></button>
          <span className="hint" style={{ margin: 0 }}>Takes about 10 seconds. Signs nothing{publicKey ? "" : ", and needs no wallet"}.</span>
        </div>
        {busy && <p className="busy">{busy}</p>}
        {error && <p className="msg err">{error}</p>}
      </section>

      {result && s && (
        <section className="card panel">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2><span className="step-n">2</span> The rate sheet <span className="tag mono">No. {result.hash.slice(0, 8).toUpperCase()}</span></h2>
            <span className={`pill ${expired ? "bad" : ""} mono`}>{expired ? "Quotes expired: price it again" : `Quotes valid ${SHEET_TTL_SEC - age}s`}</span>
          </div>
          <div className="kpis">
            <div className="kpi"><span>Rate</span><b>${s.rateUsd}</b><small>per {s.token.symbol}, {ruleLabel(s.rule)}</small></div>
            <div className="kpi"><span>Spot now</span><b>${s.spot.usd}</b><small className={Math.abs(s.spotGapBps) > 1000 ? "bad" : ""}>{s.spotGapBps >= 0 ? "+" : ""}{pct(s.spotGapBps)} vs rate</small></div>
            <div className="kpi"><span>Window</span><b>{s.rule.kind === "spot" ? "Now" : `${day(s.window.from)} – ${day(s.window.to - 1)}`}</b><small>{s.series.points.length} CoinGecko prices</small></div>
            <div className="kpi"><span>Sheet hash</span><b>{result.hash.slice(0, 12)}…</b><small>written on chain in the memo</small></div>
          </div>
          {s.alternatives && (() => {
            const total = Number(BigInt(s.totals.usdCents)) / 100;
            const tok = (rate: string) => (total / Number(rate)).toLocaleString("en-US", { maximumFractionDigits: 2 });
            const used = s.rule.kind === "spot" ? "spot" : s.rule.days === 7 ? "avg7" : "avg30";
            const rows: [keyof NonNullable<typeof s.alternatives>, string][] = [["spot", "Spot"], ["avg7", "7-day average"], ["avg30", "30-day average"]];
            return <p className="alts">Other rules today, for this ${total.toLocaleString()} payout: {rows.map(([k, label], i) => <span key={k} className={k === used ? "on" : ""}>{i > 0 ? " · " : ""}{label} <b className="mono">{tok(s.alternatives![k])} {s.token.symbol}</b></span>)}. The comparison is kept in the sheet and shown on every receipt, so anyone can see which rule you picked.</p>;
          })()}
          {s.vesting && <p className="msg warn"><b>Vesting:</b> the {s.token.symbol} part of every line is locked in Jupiter Lock, {describe(s.vesting)}, starting {new Date(s.vesting.start * 1000).toUTCString().slice(5, 16)}. The schedule is part of the sheet's hash.</p>}

          <div className="ladder">
            <h3>What selling the token costs, by size</h3>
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
            {s.batchExit && <p className={`batch-exit ${s.batchExit.exitCostBps > s.exitLimitBps ? "bad" : ""}`}><b>If every recipient sells the same day:</b> the batch's {s.token.symbol} part, sold at once, loses <b className="mono">{pct(s.batchExit.exitCostBps)}</b>. Your limit is {pct(s.exitLimitBps)}, measured on the whole batch, because recipients sell into the same pool.</p>}
            <p className="hint">Live Jupiter quotes for selling into USDC at sizes up to the whole batch, against today's spot price. The dashed line is your {pct(s.exitLimitBps)} limit. Prices: Data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>.</p>
          </div>

          {result.warnings.length > 0 && <div className="msg warn"><ul>{result.warnings.map((w, i) => <li key={i}>{w.message}</li>)}</ul></div>}

          <table className="tbl">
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
                    <td className="mono">{BigInt(l.tokenUnits) > 0n ? <>{big(BigInt(l.tokenUnits), s.token.decimals)}<small> ({usd(l.tokenCents)})</small></> : "—"}</td>
                    <td className="mono">{BigInt(l.usdcCents) > 0n ? usd(l.usdcCents) : "—"}</td>
                    <td className={`mono ${l.quote && l.quote.exitCostBps > s.exitLimitBps ? "bad" : ""}`}>{l.quote ? pct(l.quote.exitCostBps) : "—"}</td>
                    <td className="mono">{usd(soldNow)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr><td>Total</td><td className="mono">{usd(s.totals.usdCents)}</td><td className="mono">{big(BigInt(s.totals.tokenUnits), s.token.decimals)}</td><td className="mono">{BigInt(s.totals.usdcUnits) > 0n ? `$${big(BigInt(s.totals.usdcUnits), 6)}` : "—"}</td><td /><td /></tr>
            </tfoot>
          </table>
          {s.token.transferFee && <p className="hint">{s.token.symbol} charges a transfer fee; Aequum sends {big(BigInt(s.totals.sendUnits), s.token.decimals)} so recipients net the amounts above.</p>}
          <p className="hint">"Worth if sold now" is what the payout would fetch today, including any gap between spot and the rule's rate.</p>

          {shortfalls.length > 0 && <div className="msg err"><ul>{shortfalls.map((m, i) => <li key={i}>{m}</li>)}</ul></div>}
          <div className="row" style={{ marginTop: 20 }}>
            {!publicKey ? (
              <button className="btn btn-primary" onClick={() => setVisible(true)}>Connect a wallet to pay <Icon name="arrow" size={18} /></button>
            ) : s.payer !== publicKey.toBase58() ? (
              <button className="btn btn-primary" disabled={!!busy} onClick={price}>Price again with your wallet <Icon name="arrow" size={18} /></button>
            ) : (
              <button className="btn btn-primary" disabled={!!busy || expired || sent.length > 0} onClick={pay}>
                Pay {s.lines.length} recipient{s.lines.length > 1 ? "s" : ""} <Icon name="arrow" size={18} />
              </button>
            )}
            <span className="hint" style={{ margin: 0 }}>{!publicKey || s.payer !== publicKey.toBase58() ? "This is a preview. The rate sheet names the payer, so paying needs a fresh sheet priced with your wallet." : "One approval in your wallet. Aequum never holds your funds."}</span>
          </div>
          {busy && <p className="busy">{busy}</p>}
        </section>
      )}

      {sent.length > 0 && (
        <section className="card panel">
          <h2><span className="step-n" style={{ background: "var(--good)", color: "var(--card)" }}>3</span> Paid</h2>
          <ul className="sent">
            {sent.map((t, i) => (
              <li key={i}>
                <b>Lines {t.first}–{t.last}</b>
                <span className={`pill ${t.status === "failed" ? "bad" : t.status === "confirmed" ? "good" : ""}`}>{t.status}</span>
                {t.error && <span className="bad">{t.error}</span>}
                {t.signature && <>
                  <a href={`https://solscan.io/tx/${t.signature}`} target="_blank" rel="noreferrer">Solscan ↗</a>
                  <a href={`/r/${t.signature}`} onClick={(e) => { e.preventDefault(); navigate(`/r/${t.signature}`); }}>Receipt</a>
                </>}
              </li>
            ))}
          </ul>
          <p className="hint">Share each receipt link with its recipients. It recomputes the rate and the amounts from the chain and CoinGecko.</p>
          {result && sent.some((t) => t.status === "confirmed") && (() => {
            const paid = sent.filter((t) => t.status === "confirmed").map((t) => ({ ...t, blockTime: Math.floor(Date.now() / 1000) }));
            const base = `aequum-${result.sheet.token.symbol}-${result.hash.slice(0, 8)}`;
            return (
              <div className="export">
                <h3>Records for your books</h3>
                <div className="row">
                  <button className="btn btn-ghost btn-sm" onClick={() => download(`${base}.csv`, plainCsv(result.sheet, result.hash, paid, location.origin))}><Icon name="receipt" size={16} /> Payout CSV</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => download(`${base}-awaken.csv`, awakenCsv(result.sheet, result.hash, paid, "payer"))}>CSV for Awaken Tax</button>
                </div>
                <p className="hint">Every line with the dollar amount, the rate, the exact tokens and USDC sent and the transaction, ready for your accountant, payroll tool or tax software.</p>
              </div>
            );
          })()}
        </section>
      )}
    </div>
  );
}
