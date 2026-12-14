// Live exit-cost chart: what selling a payout costs at each size, from live Jupiter quotes.
// Lines draw themselves when the chart scrolls into view; hover shows exact values.
import { useEffect, useMemo, useRef, useState } from "react";
import { usd } from "./ui";

interface Curve { symbol: string; points: { usd: number; costPct: number; soldFor: number }[]; at: string }
const SERIES = [
  { symbol: "PENGUIN", color: "var(--primary)" },
  { symbol: "AGENC", color: "var(--ochre)" },
  { symbol: "JUP", color: "var(--usdc)" },
];
const W = 720, H = 380, L = 52, R = 22, T = 22, B = 46;
const SIZES = [500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000];
const xOf = (v: number) => L + ((Math.log10(v) - Math.log10(500)) / (Math.log10(50_000) - Math.log10(500))) * (W - L - R);
const short = (v: number) => (v >= 1000 ? `$${v / 1000}k` : `$${v}`);

export function LiveCurve() {
  const [curves, setCurves] = useState<Curve[]>([]);
  const [drawn, setDrawn] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let stop = false;
    Promise.all(SERIES.map((s) => fetch(`/api/curve?token=${s.symbol}`).then((r) => r.json()).catch(() => null)))
      .then((all) => { if (!stop) setCurves(all.filter((c): c is Curve => !!c?.points)); });
    return () => { stop = true; };
  }, []);
  useEffect(() => {
    const el = host.current!;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setDrawn(true); io.disconnect(); } }, { threshold: 0.35 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const maxY = useMemo(() => Math.max(10, Math.ceil(Math.max(0, ...curves.flatMap((c) => c.points.map((p) => p.costPct))) / 10) * 10), [curves]);
  const yOf = (v: number) => T + (1 - v / maxY) * (H - T - B);
  const line = (c: Curve) => c.points.map((p, i) => `${i ? "L" : "M"}${xOf(p.usd).toFixed(1)} ${yOf(p.costPct).toFixed(1)}`).join("");
  const area = (c: Curve) => `${line(c)} L${xOf(c.points.at(-1)!.usd).toFixed(1)} ${yOf(0)} L${xOf(c.points[0].usd).toFixed(1)} ${yOf(0)} Z`;
  const yTicks = Array.from({ length: maxY / 10 + 1 }, (_, i) => i * 10);
  const byPoint = hover === null ? null : SIZES[hover];

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    SIZES.forEach((s, i) => { if (Math.abs(xOf(s) - x) < Math.abs(xOf(SIZES[best]) - x)) best = i; });
    setHover(best);
  };

  return (
    <div ref={host} className={`card curve ${drawn ? "drawn" : ""}`}>
      <div className="curve-head">
        <div>
          <span className="tag"><i className="dot" /> Live Jupiter quotes</span>
          <h3>What selling a payout costs, by size</h3>
        </div>
        <div className="curve-legend">
          {SERIES.map((s) => {
            const c = curves.find((x) => x.symbol === s.symbol);
            const p = c?.points.find((q) => q.usd === (byPoint ?? 10_000));
            return (
              <span key={s.symbol}>
                <i style={{ background: s.color }} />
                <b>{s.symbol}</b>
                <span className="mono">{p ? `${p.costPct.toFixed(2)}%` : "…"}</span>
              </span>
            );
          })}
          <small className="muted">{byPoint ? `selling ${usd(byPoint, 0)}` : "selling $10,000"}</small>
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)} role="img"
        aria-label={`Chart: the cost of selling a payout rises with its size. ${curves.map((c) => `${c.symbol} costs ${c.points.at(-1)?.costPct.toFixed(1)}% at $50,000`).join("; ")}.`}>
        <defs>
          {SERIES.map((s) => (
            <linearGradient key={s.symbol} id={`fill-${s.symbol}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" style={{ stopColor: s.color, stopOpacity: 0.22 }} />
              <stop offset="1" style={{ stopColor: s.color, stopOpacity: 0 }} />
            </linearGradient>
          ))}
        </defs>
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={yOf(v)} y2={yOf(v)} stroke="var(--line)" />
            <text x={L - 10} y={yOf(v) + 4} textAnchor="end" className="ax">{v}%</text>
          </g>
        ))}
        {SIZES.map((s) => <text key={s} x={xOf(s)} y={H - B + 22} textAnchor="middle" className="ax">{short(s)}</text>)}
        <text x={(L + W - R) / 2} y={H - 4} textAnchor="middle" className="ax">Payout size, sold at once into USDC</text>

        <line x1={L} x2={W - R} y1={yOf(2)} y2={yOf(2)} stroke="var(--good)" strokeWidth="1.5" strokeDasharray="6 5" />
        <text x={W - R} y={yOf(2) - 7} textAnchor="end" className="ax" fill="var(--good)" style={{ fill: "var(--good)" }}>2% limit</text>

        {curves.map((c) => {
          const s = SERIES.find((x) => x.symbol === c.symbol)!;
          return (
            <g key={c.symbol}>
              <path d={area(c)} fill={`url(#fill-${c.symbol})`} className="c-area" />
              <path d={line(c)} fill="none" stroke={s.color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" pathLength={1} className="c-line" />
              {c.points.map((p, i) => (
                <circle key={i} cx={xOf(p.usd)} cy={yOf(p.costPct)} r={hover === i ? 6 : 4} fill="var(--card)" stroke={s.color} strokeWidth="2.5"
                  className="c-dot" style={{ transitionDelay: `${0.25 + i * 0.16}s` }} />
              ))}
              <circle cx={xOf(c.points.at(-1)!.usd)} cy={yOf(c.points.at(-1)!.costPct)} r="10" fill={s.color} className="c-pulse" />
            </g>
          );
        })}
        {hover !== null && <line x1={xOf(SIZES[hover])} x2={xOf(SIZES[hover])} y1={T} y2={yOf(0)} stroke="var(--muted)" strokeDasharray="3 4" />}
      </svg>
      <p className="hint" style={{ padding: "0 6px 4px" }}>The dashed green line is your 2% limit: above it, Aequum pays USDC. Each point is a live Jupiter quote for selling that much of the token into USDC, against today's spot price (Data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>). Refreshed every 10 minutes. Hover to compare.</p>
    </div>
  );
}

/** The one-line takeaway beside the chart, computed from the same live quotes. */
export function useCurveFacts() {
  const [facts, setFacts] = useState<{ thin: number; liquid: number; big: number } | null>(null);
  useEffect(() => {
    Promise.all(["PENGUIN", "JUP"].map((t) => fetch(`/api/curve?token=${t}`).then((r) => r.json()).catch(() => null))).then(([p, j]) => {
      if (!p?.points || !j?.points) return;
      setFacts({
        thin: p.points.find((x: { usd: number }) => x.usd === 10_000)?.costPct ?? 0,
        liquid: j.points.find((x: { usd: number }) => x.usd === 10_000)?.costPct ?? 0,
        big: p.points.at(-1)?.costPct ?? 0,
      });
    });
  }, []);
  return facts;
}
