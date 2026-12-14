import { useEffect, useState } from "react";
import { centsToUsd, unitsToUi } from "../src/core/decimal";
import { ruleLabel, short } from "../src/core/sheet";
import { receipt, type Receipt } from "./api";
import { navigate } from "./App";
import { Guilloche, GuillocheBand } from "./ui";

export function ReceiptPage({ signature }: { signature?: string }) {
  const [input, setInput] = useState(signature ?? "");
  const [data, setData] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setData(null); setError(null);
    if (!signature) return;
    setBusy(true);
    receipt(signature).then(setData).catch((e) => setError((e as Error).message)).finally(() => setBusy(false));
  }, [signature]);

  const s = data?.sheet;
  return (
    <>
      <section className="hero slim">
        <div className="hero-copy">
        <p className="eyebrow">Receipts</p>
        <h1>Check a payout</h1>
        <p className="lede">Paste the transaction signature of an Aequum payout. The checks recompute the rate and every amount from the recorded CoinGecko prices, re-fetch them from CoinGecko, and match each transfer on chain.</p>
        </div>
      </section>
      <section className="card">
        <div className="row">
          <input className="mono grow" placeholder="Transaction signature" value={input} onChange={(e) => setInput(e.target.value.trim())} spellCheck={false} />
          <button className="primary" onClick={() => navigate(`/r/${input}`)} disabled={!input}>Check</button>
        </div>
        {busy && <p className="busy">Reading the transaction and re-fetching CoinGecko prices…</p>}
        {error && <p className="bad">{error}</p>}
      </section>

      {data && (
        <section className="card sheet">
          <GuillocheBand />
          <div className={`seal ${data.ok ? "seal-ok" : "seal-bad"}`}>
            <Guilloche size={150} rings={3} speed={0.6} className="seal-art" />
            <span className="seal-mark">{data.ok ? "✓" : "✗"}</span>
          </div>
          <div className="sheet-head">
            <h2>{data.ok ? "This payout checks out" : "This payout does not check out"}</h2>
            <a href={`https://solscan.io/tx/${data.signature}`} target="_blank" rel="noreferrer">Solscan</a>
          </div>
          {s && (
            <p className="lead">
              {s.lines.length} payout{s.lines.length > 1 ? "s" : ""} totalling ${Number(centsToUsd(BigInt(s.totals.usdCents))).toLocaleString()} in {s.token.symbol} at
              <b className="mono"> ${s.rateUsd}</b> ({ruleLabel(s.rule)}), priced {new Date(s.createdAt).toUTCString()}. This transaction pays lines {data.first}–{data.last}.
            </p>
          )}
          <ul className="checks">
            {data.checks.map((c, i) => (
              <li key={i} className={c.ok === true ? "good" : c.ok === false ? "bad" : "na"}>
                <span className="tick">{c.ok === true ? "✓" : c.ok === false ? "✗" : "–"}</span>
                <span>{c.name}</span>
                <small className="mono">{c.detail}</small>
              </li>
            ))}
          </ul>
          {s && (
            <table>
              <thead><tr><th>#</th><th>Recipient</th><th>Promised</th><th>{s.token.symbol}</th><th>USDC</th></tr></thead>
              <tbody>
                {s.lines.map((l, i) => (
                  <tr key={i} className={data.first && data.last && i + 1 >= data.first && i + 1 <= data.last ? "" : "dim"}>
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
          {data.hash && <p className="hint">Full rate sheet: <a href={`/api/sheet/${data.hash}`} target="_blank" rel="noreferrer" className="mono">{data.hash}</a>. Prices: Data provided by <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">CoinGecko</a>.</p>}
        </section>
      )}
    </>
  );
}
