import { useEffect, useState } from "react";
import { centsToUsd, unitsToUi } from "../src/core/decimal";
import { ruleLabel, short } from "../src/core/sheet";
import { awakenCsv, plainCsv } from "../src/core/csv";
import { receipt, type Receipt } from "./api";
import { navigate } from "./App";
import { Icon, download } from "./ui";

export function ReceiptPage({ signature }: { signature?: string }) {
  const [input, setInput] = useState(signature ?? "");
  const [data, setData] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setData(null); setError(null);
    if (!signature) return;
    setInput(signature);
    setBusy(true);
    receipt(signature).then(setData).catch((e) => setError((e as Error).message)).finally(() => setBusy(false));
  }, [signature]);

  const s = data?.sheet;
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
              {s && <p className="muted">{s.lines.length} payout{s.lines.length > 1 ? "s" : ""} totalling ${Number(centsToUsd(BigInt(s.totals.usdCents))).toLocaleString()} in {s.token.symbol} at <b className="mono">${s.rateUsd}</b> ({ruleLabel(s.rule)}), priced {new Date(s.createdAt).toUTCString()}. This transaction pays lines {data.first}–{data.last}.</p>}
            </div>
          </div>
          <ul className="clist">
            {data.checks.map((c, i) => (
              <li key={i} className={c.ok === true ? "ok" : c.ok === false ? "no" : "na"}>
                <span className="t">{c.ok === true ? "✓" : c.ok === false ? "✗" : "–"}</span>
                <span>{c.name}</span>
                <small>{c.detail}</small>
              </li>
            ))}
          </ul>
          {s && (
            <table className="tbl">
              <thead><tr><th>#</th><th>Recipient</th><th>Promised</th><th>{s.token.symbol}</th><th>USDC</th></tr></thead>
              <tbody>
                {s.lines.map((l, i) => (
                  <tr key={i} className={inRange(i) ? "" : "dim"}>
                    <td>{i + 1}</td>
                    <td className="mono">{short(l.recipient)}</td>
                    <td className="mono">${centsToUsd(BigInt(l.usdCents))}</td>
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
