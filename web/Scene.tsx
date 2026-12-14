// "Watch a payout": dollars leave the treasury, Aequum prices them, and each wallet receives its token part
// (blue) and USDC part (yellow), then a check mark and a receipt. One JavaScript clock drives every element,
// so dots, checks and the receipt stay in sync. Under reduced motion it shows the finished state.
import { useEffect, useRef } from "react";

const CYCLE = 6.5; // seconds per loop
const TRAVEL = 1.6; // seconds a dot takes along its path
const WALLETS = [
  { y: 62, name: "Wallet A", usd: "$500", note: "all in token", token: 2, usdc: 0 },
  { y: 160, name: "Wallet B", usd: "$1,200", note: "mostly token", token: 2, usdc: 1 },
  { y: 258, name: "Wallet C", usd: "$12,000", note: "mostly USDC", token: 1, usdc: 3 },
];
const PATHS = ["M178 160 L366 160", "M494 160 C610 160 640 62 742 62", "M494 160 L742 160", "M494 160 C610 160 640 258 742 258"];

interface DotSpec { path: number; color: string; start: number }
const DOTS: DotSpec[] = [
  ...[0, 0.3, 0.6].map((s) => ({ path: 0, color: "var(--good)", start: s })),
  ...WALLETS.flatMap((w, i) => [
    ...Array.from({ length: w.token }, (_, k) => ({ path: i + 1, color: "var(--primary)", start: 1.5 + k * 0.3 })),
    ...Array.from({ length: w.usdc }, (_, k) => ({ path: i + 1, color: "var(--sun)", start: 1.65 + k * 0.3 })),
  ]),
];
const ARRIVE = Math.max(...DOTS.map((d) => d.start)) + TRAVEL; // when the last dot lands

const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

export function PayoutScene() {
  const pathRefs = useRef<(SVGPathElement | null)[]>([]);
  const dotRefs = useRef<(SVGCircleElement | null)[]>([]);
  const checkRefs = useRef<(SVGGElement | null)[]>([]);
  const receiptRef = useRef<SVGGElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const lens = pathRefs.current.map((p) => p?.getTotalLength() ?? 0);
    let raf = 0, visible = true;
    const t0 = performance.now();
    const frame = (now: number) => {
      const t = still ? ARRIVE + 0.5 : ((now - t0) / 1000) % CYCLE;
      DOTS.forEach((d, i) => {
        const el = dotRefs.current[i], path = pathRefs.current[d.path];
        if (!el || !path) return;
        const p = (t - d.start) / TRAVEL;
        if (p <= 0 || p >= 1 || still) { el.setAttribute("opacity", "0"); return; }
        const pt = path.getPointAtLength(ease(p) * lens[d.path]);
        el.setAttribute("cx", pt.x.toFixed(1));
        el.setAttribute("cy", pt.y.toFixed(1));
        el.setAttribute("opacity", p < 0.08 ? String(p / 0.08) : p > 0.92 ? String((1 - p) / 0.08) : "1");
      });
      // Each wallet's check appears when its last dot lands; everything fades just before the loop restarts.
      const fade = t > CYCLE - 0.4 ? Math.max(0, (CYCLE - t) / 0.4) : 1;
      WALLETS.forEach((_, i) => {
        const last = Math.max(...DOTS.filter((d) => d.path === i + 1).map((d) => d.start)) + TRAVEL;
        const o = t < last ? 0 : Math.min(1, (t - last) / 0.25) * fade;
        checkRefs.current[i]?.setAttribute("opacity", String(o));
        checkRefs.current[i]?.setAttribute("transform", `translate(906 ${WALLETS[i].y + 12}) scale(${0.6 + 0.4 * Math.min(1, o * 1.2)})`);
      });
      receiptRef.current?.setAttribute("opacity", String(t < ARRIVE + 0.2 ? 0 : Math.min(1, (t - ARRIVE - 0.2) / 0.3) * fade));
      if (!still && visible) raf = requestAnimationFrame(frame);
    };
    const io = new IntersectionObserver(([e]) => {
      const was = visible; visible = e.isIntersecting;
      if (visible && !was && !still) raf = requestAnimationFrame(frame);
    });
    if (hostRef.current) io.observe(hostRef.current);
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); io.disconnect(); };
  }, []);

  return (
    <div ref={hostRef} className="card scene" role="img" aria-label="Animation: $13,700 owed leaves the treasury, Aequum sets the rate, checks the exit and splits it; three wallets receive their token and USDC parts, and each gets a check mark and a receipt.">
      <svg viewBox="0 0 960 320" aria-hidden>
        <defs>
          <linearGradient id="sc-g" x1="0" x2="1"><stop offset="0" stopColor="var(--primary)" /><stop offset="1" stopColor="var(--violet)" /></linearGradient>
          <filter id="sc-glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="8" /></filter>
        </defs>

        {PATHS.map((d, i) => <path key={i} ref={(el) => { pathRefs.current[i] = el; }} d={d} stroke="var(--line-2)" strokeWidth="2" fill="none" strokeDasharray="4 6" />)}

        <rect x="28" y="112" width="150" height="96" rx="18" fill="var(--card)" stroke="var(--line-2)" />
        <text x="103" y="146" textAnchor="middle" fontSize="13" fill="var(--muted)" fontFamily="var(--sans)">Treasury owes</text>
        <text x="103" y="176" textAnchor="middle" fontSize="24" fontWeight="700" fill="var(--ink)" fontFamily="var(--mono)">$13,700</text>
        <text x="103" y="196" textAnchor="middle" fontSize="11.5" fill="var(--muted)" fontFamily="var(--sans)">3 payouts</text>

        <circle className="scene-pulse" cx="430" cy="160" r="66" fill="url(#sc-g)" opacity="0.35" filter="url(#sc-glow)" />
        <circle cx="430" cy="160" r="58" fill="url(#sc-g)" />
        <path d="M408 148h44M408 172h26" stroke="#fff" strokeWidth="8" strokeLinecap="round" />
        <path d="M442 172h10" stroke="#ffd23f" strokeWidth="8" strokeLinecap="round" />
        <text x="430" y="246" textAnchor="middle" fontSize="13" fontWeight="600" fill="var(--ink)" fontFamily="var(--sans)">Rate · Exit · Split</text>
        <text x="430" y="264" textAnchor="middle" fontSize="11.5" fill="var(--muted)" fontFamily="var(--sans)">CoinGecko prices, Jupiter quotes</text>

        {WALLETS.map((w, i) => (
          <g key={w.name}>
            <rect x="742" y={w.y - 34} width="190" height="68" rx="16" fill="var(--card)" stroke="var(--line-2)" />
            <text x="762" y={w.y - 7} fontSize="13" fill="var(--muted)" fontFamily="var(--sans)">{w.name} · {w.note}</text>
            <text x="762" y={w.y + 19} fontSize="20" fontWeight="700" fill="var(--ink)" fontFamily="var(--mono)">{w.usd}</text>
            <g ref={(el) => { checkRefs.current[i] = el; }} opacity="0" transform={`translate(906 ${w.y + 12})`}>
              <circle r="13" fill="var(--good)" />
              <path d="M-7 0 l5 5 l9 -10" stroke="var(--card)" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
            </g>
          </g>
        ))}

        {DOTS.map((d, i) => <circle key={i} ref={(el) => { dotRefs.current[i] = el; }} r="7" fill={d.color} stroke="var(--card)" strokeWidth="2" opacity="0" />)}

        <g ref={receiptRef} opacity="0">
          <rect x="330" y="20" width="200" height="34" rx="17" fill="#ffd23f" />
          <text x="430" y="42" textAnchor="middle" fontSize="13" fontWeight="700" fill="#0e1330" fontFamily="var(--sans)">Receipt · sheet hash on chain</text>
        </g>
      </svg>
      <div className="scene-cap">
        <span className="legend"><span><i style={{ background: "var(--primary)" }} />Your token</span><span><i style={{ background: "var(--sun)" }} />USDC</span><span><i style={{ background: "var(--good)" }} />Dollars owed</span></span>
        <span>Illustration: the split follows each payout's live exit cost.</span>
      </div>
    </div>
  );
}
