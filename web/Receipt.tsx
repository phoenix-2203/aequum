import { formatMoney, sumAmounts } from "../src/core/fiat";
import { useEffect, useState } from "react";
import { centsToUsd, unitsToUi } from "../src/core/decimal";
import { ruleLabel, short } from "../src/core/sheet";
import { describe as describeVesting, unlockSchedule } from "../src/core/vesting";
import { awakenCsv, plainCsv } from "../src/core/csv";
import { receipt, type Receipt } from "./api";
import { navigate } from "./App";
import { Icon, download } from "./ui";

export function ReceiptPage({ signature }: { signature?: string }) {
  const [input, setInput] = useState(signature ?? "");
  const [data, setData] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A recipient's own link: /r/<signature>?to=<their wallet> shows their line first.
  const [to, setTo] = useState(() => new URLSearchParams(location.search).get("to"));

  useEffect(() => {
    setData(null); setError(null);
    if (!signature) return;
    setInput(signature);
    setBusy(true);
    receipt(signature).then(setData).catch((e) => setError((e as Error).message)).finally(() => setBusy(false));
  }, [signature]);

  const s = data?.sheet;
  const mine = s && to ? s.lines.findIndex((l) => l.recipient === to) : -1;
  const when = (t: number) => new Date(t * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
  const ui = (u: bigint) => Number(unitsToUi(u, s!.token.decimals)).toLocaleString("en-US", { maximumFractionDigits: 6 });
  const inRange = (i: number) => data?.first != null && data?.last != null && i + 1 >= data.first && i + 1 <= data.last;
  return (
    <div className="wrap">
      <div className="page-head">
        <span className="eyebrow">Receipts</span>
        <h1>Check a payout.</h1>
        <p>Paste the transaction signature of an Aequum payout. Aequum recomputes the rate and every amount from the recorded CoinGecko prices, re-fetches them from CoinGecko, and matches each transfer on chain.</p>
      </div>
      <section className="card panel no-print">
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (input) navigate(`/r/${input.trim()}`); }}>
          <input className="input mono" style={{ flex: 1, minWidth: 260 }} placeholder="Transaction signature" value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false} aria-label="Transaction signature" />
          <button className="btn btn-primary" disabled={!input}>Check <Icon name="arrow" size={18} /></button>
        </form>
        {busy && <p className="busy">Reading the transaction and re-fetching CoinGecko prices…</p>}
        {error && <p className="msg err">{error}</p>}
      </section>

      {data && (
        <section className="card panel">
          <div className={`verdict ${data.ok ? "ok" : "no"}`}>
            <span className="seal">{data.ok ? "✓" : "✗"}</span>
            <div>
              <h2>{data.ok ? "This payout checks out" : "This payout does not check out"}</h2>
              {s && <p className="muted">{s.lines.length} payout{s.lines.length > 1 ? "s" : ""} totalling {s.fiat ? `${formatMoney(sumAmounts(s.fiat.amounts), s.fiat.code)} ($${Number(centsToUsd(BigInt(s.totals.usdCents))).toLocaleString()})` : `$${Number(centsToUsd(BigInt(s.totals.usdCents))).toLocaleString()}`} in {s.token.symbol} at <b className="mono">${s.rateUsd}</b> ({ruleLabel(s.rule)}), priced {new Date(s.createdAt).toUTCString()}. This transaction pays lines {data.first}–{data.last}.</p>}
            </div>
          </div>
          {s && mine >= 0 && (() => {
            const l = s.lines[mine];
            const check = data.checks.find((c) => c.name.startsWith(`Line ${mine + 1} `));
            const sched = s.vesting && BigInt(l.tokenUnits) > 0n ? unlockSchedule(BigInt(l.tokenUnits), s.vesting) : null;
            return (
              <div className="mine">
                <h3>Your payout <span className="mono muted">line {mine + 1} · {short(l.recipient)}</span></h3>
                <p>Promised <b className="mono">{s.fiat ? `${formatMoney(s.fiat.amounts[mine], s.fiat.code)} ($${Number(centsToUsd(BigInt(l.usdCents))).toLocaleString("en-US", { minimumFractionDigits: 2 })})` : `$${Number(centsToUsd(BigInt(l.usdCents))).toLocaleString("en-US", { minimumFractionDigits: 2 })}`}</b>
                  {BigInt(l.tokenUnits) > 0n && <>: <b className="mono">{ui(BigInt(l.tokenUnits))} {s.token.symbol}</b> at ${s.rateUsd}</>}
                  {BigInt(l.usdcUnits) > 0n && <>{BigInt(l.tokenUnits) > 0n ? " and " : ": "}<b className="mono">{unitsToUi(BigInt(l.usdcUnits), 6)} USDC</b></>}.</p>
                {check ? <p className={check.ok ? "good" : "bad"}>{check.ok ? "✓" : "✗"} {check.name.replace(`Line ${mine + 1}`, "Your line")}: {check.detail}</p>
                  : <p className="muted">This transaction pays lines {data.first}–{data.last}; yours is paid in another transaction of the same sheet. See the check "Every line of this sheet" below.</p>}
                {sched && s.vesting && (
                  <div className="sched">
                    <p>Locked in Jupiter Lock, {describeVesting(s.vesting)}. Nobody can cancel it or send it elsewhere.</p>
                    <ul>
                      {sched.cliffUnits > 0n && <li><span className="mono">{when(sched.cliffAt)}</span> {ui(sched.cliffUnits)} {s.token.symbol} {sched.cliffAt > s.vesting.start ? "at the cliff" : "at once"}</li>}
                      <li><span className="mono">{when(sched.firstAt)}</span> first of {sched.periods} unlocks of {ui(sched.perPeriod)} {s.token.symbol}</li>
                      <li><span className="mono">{when(sched.lastAt)}</span> last unlock: everything is claimable</li>
                    </ul>
                    <a className="btn btn-primary btn-sm" href="https://lock.jup.ag" target="_blank" rel="noreferrer">Claim on lock.jup.ag ↗</a>
                    <p className="hint">Connect this wallet on lock.jup.ag to claim what has unlocked.</p>
                  </div>
                )}
                <button className="btn btn-ghost btn-sm no-print" onClick={() => { setTo(null); history.replaceState(null, "", location.pathname); }}>Show every line</button>
              </div>
            );
          })()}
          <ul className="clist">
            {data.checks.map((c, i) => (
              <li key={i} className={c.ok === true ? "ok" : c.ok === false ? "no" : "na"}>
                <span className="t">{c.ok === true ? "✓" : c.ok === false ? "✗" : "–"}</span>
                <span>{c.name}</span>
                <small>{c.detail}</small>
              </li>
            ))}
          </ul>
          {s && mine < 0 && <p className="hint">Each recipient can open their own view: click their address, or share <span className="mono">/r/{data.signature.slice(0, 6)}…?to=&lt;wallet&gt;</span>.</p>}
          {s && (
            <table className="tbl">
              <thead><tr><th>#</th><th>Recipient</th><th>Promised</th><th>{s.token.symbol}</th><th>USDC</th></tr></thead>
              <tbody>
                {s.lines.map((l, i) => mine >= 0 && i !== mine ? null : (
                  <tr key={i} className={inRange(i) ? "" : "dim"}>
                    <td>{i + 1}</td>
                    <td className="mono"><a href={`?to=${l.recipient}`} title="This recipient's own view" onClick={(e) => { e.preventDefault(); setTo(l.recipient); history.replaceState(null, "", `?to=${l.recipient}`); scrollTo({ top: 0 }); }}>{short(l.recipient)}</a></td>
                    <td className="mono">{s.fiat ? <>{formatMoney(s.fiat.amounts[i], s.fiat.code)} <small className="muted">(${centsToUsd(BigInt(l.usdCents))})</small></> : `$${centsToUsd(BigInt(l.usdCents))}`}</td>
                    <td className="mono">{unitsToUi(BigInt(l.tokenUnits), s.token.decimals)}</td>
                    <td className="mono">{BigInt(l.usdcUnits) > 0n ? unitsToUi(BigInt(l.usdcUnits), 6) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="row" style={{ marginTop: 18 }}>
            <a className="btn btn-ghost btn-sm" href={`https://solscan.io/tx/${data.signature}`} target="_blank" rel="noreferrer">View on Solscan ↗</a>
            {data.hash && <a className="btn btn-ghost btn-sm" href={`/api/sheet/${data.hash}`} target="_blank" rel="noreferrer">Download the rate sheet</a>}
            {s && data.hash && data.first != null && data.last != null && (() => {
              const paid = [{ first: data.first, last: data.last, signature: data.signature, blockTime: data.blockTime }];
              const base = `aequum-receipt-${data.signature.slice(0, 8)}`;
              return <>
                <button className="btn btn-ghost btn-sm" onClick={() => download(`${base}.csv`, plainCsv(s, data.hash!, paid, location.origin))}>Payout CSV</button>
                <button className="btn btn-ghost btn-sm" onClick={() => download(`${base}-recipients-awaken.csv`, awakenCsv(s, data.hash!, paid, "recipient"))}>CSV for Awaken Tax (recipients)</button>
              </>;
            })()}
            <button className="btn btn-ghost btn-sm" onClick={() => print()}>Save as PDF</button>
          </div>
          <p className="hint">Prices: Data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>.</p>
        </section>
      )}
    </div>
  );
}
