// A receipt that prints itself with today's real numbers, then gets stamped. Loops gently.
// The figures are live (CoinGecko price, Jupiter quote); the sheet hash is an example and labelled as such.
import { useEffect, useRef, useState } from "react";
import { Mark, Tween, usd } from "./ui";

interface Estimate { symbol: string; usd: number; price: number; tokens: number; soldFor: number; lossPct: number; costPct: number; safeUsd: number; at: string }
const HEX = "0123456789abcdef";
const randHex = (n: number) => Array.from({ length: n }, () => HEX[Math.floor(Math.random() * 16)]).join("");

export function LiveReceipt() {
  const [est, setEst] = useState<Estimate | null>(null);
  const [step, setStep] = useState(0); // how many lines are printed
  const [hash, setHash] = useState(randHex(16));
  const [stamped, setStamped] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const still = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => {
    fetch("/api/estimate?token=PENGUIN&usd=5000").then((r) => r.json()).then((j) => { if (!j.error) setEst(j); }).catch(() => {});
  }, []);

  const rows = est ? [
    ["Promised", usd(est.usd), ""],
    ["Paid in", est.symbol, ""],
    ["Rate · spot, CoinGecko", `$${est.price.toPrecision(4)}`, ""],
    ["Tokens owed", est.tokens.toLocaleString("en-US", { maximumFractionDigits: 0 }), "num"],
    ["If sold now · Jupiter", usd(est.soldFor), "num"],
    ["Hidden cost", `−${usd(est.usd - est.soldFor)} · ${est.lossPct.toFixed(2)}%`, "bad"],
    [`Sent in ${est.symbol}`, usd(Math.min(est.usd, est.safeUsd)), "tok"],
    ["Sent in USDC", usd(est.usd - Math.min(est.usd, est.safeUsd)), "usdc"],
  ] as const : [];

  // The print loop: one line at a time, then the hash resolves, then the stamp, then a pause and reprint.
  useEffect(() => {
    if (!est) return;
    if (still) { setStep(rows.length + 1); setStamped(true); return; }
    let alive = true;
    const timers: number[] = [];
    const run = () => {
      setStep(0); setStamped(false);
      for (let i = 1; i <= rows.length + 1; i++) timers.push(window.setTimeout(() => alive && setStep(i), 350 + i * 420));
      const hashAt = 350 + (rows.length + 1) * 420;
      for (let k = 0; k < 12; k++) timers.push(window.setTimeout(() => alive && setHash(randHex(16)), hashAt + k * 60));
      timers.push(window.setTimeout(() => alive && setStamped(true), hashAt + 900));
      timers.push(window.setTimeout(() => alive && run(), hashAt + 6200));
    };
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { io.disconnect(); run(); } }, { threshold: 0.3 });
    io.observe(host.current!);
    return () => { alive = false; timers.forEach(clearTimeout); io.disconnect(); };
  }, [est]); // eslint-disable-line react-hooks/exhaustive-deps

  const tokenShare = est ? Math.min(est.usd, est.safeUsd) / est.usd : 0;
  return (
    <div ref={host} className="receipt-stage">
      <div className="receipt-shadow"><div className={`receipt ${stamped ? "is-stamped" : ""}`} aria-label={est ? `Example Aequum receipt: $${est.usd.toLocaleString()} promised in ${est.symbol}, ${Math.round(est.tokens).toLocaleString()} tokens owed, ${usd(est.soldFor)} if sold now` : "Example Aequum receipt with live numbers"}>
        <div className="r-head">
          <Mark size={30} />
          <div><b>Aequum rate sheet</b><small className="mono">No. {hash.slice(0, 8).toUpperCase()}</small></div>
          <span className="r-live"><i className="dot" /> live</span>
        </div>
        <div className="r-rule" />
        {!est && <p className="muted" style={{ padding: "18px 0" }}>Fetching live numbers…</p>}
        {rows.map(([k, v, kind], i) => (
          <div key={k} className={`r-row ${step > i ? "on" : ""} ${kind}`}>
            <span>{k}</span>
            <b className="mono">{kind === "num" && est ? <Tween value={step > i ? (k === "Tokens owed" ? est.tokens : est.soldFor) : 0} format={(n) => (k === "Tokens owed" ? n.toLocaleString("en-US", { maximumFractionDigits: 0 }) : usd(n))} /> : v}</b>
          </div>
        ))}
        {est && (
          <div className={`r-split ${step > rows.length - 1 ? "on" : ""}`}>
            <i className="tok" style={{ width: `${tokenShare * 100}%` }} /><i className="usd" style={{ width: `${(1 - tokenShare) * 100}%` }} />
          </div>
        )}
        <div className="r-rule" />
        <div className={`r-row hash ${step > rows.length ? "on" : ""}`}><span>Sheet hash · in the memo</span><b className="mono">{hash}…</b></div>
        <div className={`stamp ${stamped ? "on" : ""}`}><span>✓ Verified</span><small>rate, amounts, transfers</small></div>
      </div></div>
      <p className="hint receipt-cap">Example receipt with today's live numbers for a $5,000 payout. The hash is illustrative.</p>
    </div>
  );
}
