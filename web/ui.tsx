import { useEffect, useRef, useState } from "react";

export interface LiveToken {
  symbol: string; mint: string; price: number; change24h: number | null; spark: number[];
  exit: { usd: number; soldFor: number; costPct: number; at: string } | null;
}
export interface Live { updatedAt: string; tokens: LiveToken[]; errors: string[] }

/** The mark: an equals sign in a seal. The lower bar splits into the token part and the USDC part. */
export function Mark({ size = 32, title }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" role={title ? "img" : undefined} aria-hidden={title ? undefined : true}>
      {title && <title>{title}</title>}
      <circle cx="20" cy="20" r="18.6" fill="none" stroke="var(--gilt)" strokeWidth="1.1" />
      <circle cx="20" cy="20" r="15.6" fill="none" stroke="var(--gilt)" strokeWidth="0.6" strokeDasharray="0.8 1.6" />
      <path d="M11 16h18" stroke="var(--paper)" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M11 24h11" stroke="var(--paper)" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M25 24h4" stroke="var(--gilt)" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  );
}

const reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A guilloche rosette, the engraved pattern printed on banknotes so they can't be copied.
 * Drawn from nested sine waves and turned very slowly. Pauses off-screen and for reduced motion.
 */
export function Guilloche({ size = 560, rings = 4, className, speed = 1 }: { size?: number; rings?: number; className?: string; speed?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current!;
    const dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = size * dpr; cv.height = size * dpr;
    const x = cv.getContext("2d")!;
    x.scale(dpr, dpr);
    const css = getComputedStyle(document.documentElement);
    const gilt = css.getPropertyValue("--gilt-rgb").trim() || "201,174,110";
    const paper = css.getPropertyValue("--paper-rgb").trim() || "236,230,216";
    let t = 0, raf = 0, visible = true;
    const still = reducedMotion();
    const c = size / 2, base = size * 0.17, step = size * 0.07;
    // Each ring is a smooth wave drawn several times with a small phase shift: the strands weave into the
    // moire of an engraved plate. Two slow terms make it breathe.
    const draw = () => {
      x.clearRect(0, 0, size, size);
      for (let k = 0; k < rings; k++) {
        const f = 16 + 4 * k, copies = 9;
        const gold = k % 2 === 0;
        x.lineWidth = gold ? 0.6 : 0.45;
        x.strokeStyle = gold ? `rgba(${gilt},0.5)` : `rgba(${paper},0.2)`;
        for (let j = 0; j < copies; j++) {
          const ph = (j / copies) * (Math.PI * 2) / f * 2.2;
          x.beginPath();
          const N = 900;
          for (let i = 0; i <= N; i++) {
            const a = (i / N) * Math.PI * 2;
            const r = base + k * step
              + size * 0.03 * Math.sin(f * (a + ph) + t * (k % 2 ? -1 : 1))
              + size * 0.012 * Math.sin(3 * a + t * 0.7 + k);
            const px = c + r * Math.cos(a), py = c + r * Math.sin(a);
            if (i) x.lineTo(px, py); else x.moveTo(px, py);
          }
          x.stroke();
        }
      }
      if (!still && visible) { t += 0.0045 * speed; raf = requestAnimationFrame(draw); }
    };
    const io = new IntersectionObserver(([e]) => {
      const was = visible; visible = e.isIntersecting;
      if (visible && !was && !still) raf = requestAnimationFrame(draw);
    });
    io.observe(cv);
    draw();
    return () => { cancelAnimationFrame(raf); io.disconnect(); };
  }, [size, rings, speed]);
  return <canvas ref={ref} className={className} style={{ width: size, height: size }} aria-hidden />;
}

/** A thin band of engraved waves, used as a border on documents. */
export function GuillocheBand({ height = 18 }: { height?: number }) {
  const w = 600;
  const paths = [0, 1, 2, 3].map((k) => {
    let d = "";
    for (let i = 0; i <= 300; i++) {
      const xx = (i / 300) * w;
      const y = height / 2 + (height / 2 - 2) * Math.sin(i / 300 * Math.PI * 2 * 24 + k * 0.8) * Math.cos(i / 300 * Math.PI * 2 * 3 + k);
      d += `${i ? "L" : "M"}${xx.toFixed(1)} ${y.toFixed(1)}`;
    }
    return d;
  });
  return (
    <svg className="band" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" height={height} aria-hidden>
      {paths.map((d, i) => <path key={i} d={d} fill="none" stroke={i % 2 ? "var(--paper)" : "var(--gilt)"} strokeOpacity={i % 2 ? 0.25 : 0.7} strokeWidth="0.6" vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}

export function Spark({ data, width = 64, height = 18 }: { data: number[]; width?: number; height?: number }) {
  if (data.length < 2) return <svg width={width} height={height} aria-hidden />;
  const min = Math.min(...data), max = Math.max(...data), span = max - min || 1;
  const d = data.map((v, i) => `${i ? "L" : "M"}${((i / (data.length - 1)) * width).toFixed(1)} ${(height - 1 - ((v - min) / span) * (height - 2)).toFixed(1)}`).join("");
  const up = data[data.length - 1] >= data[0];
  return <svg width={width} height={height} aria-hidden><path d={d} fill="none" stroke={up ? "var(--ok)" : "var(--cost)"} strokeWidth="1.2" /></svg>;
}

export function fmtPrice(p: number): string {
  if (p >= 1) return p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const digits = Math.max(2, -Math.floor(Math.log10(p)) + 3);
  return p.toFixed(Math.min(digits, 12));
}

/** Poll the live endpoint. Shared by the ticker and the hero so the page makes one request a minute. */
export function useLive(): Live | null {
  const [live, setLive] = useState<Live | null>(null);
  useEffect(() => {
    let stop = false;
    const load = () => fetch("/api/live").then((r) => r.json()).then((j: Live) => { if (!stop && j.tokens?.length) setLive(j); }).catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    return () => { stop = true; clearInterval(t); };
  }, []);
  return live;
}

/** A number that eases to its new value, so live updates read as motion rather than a jump. */
export function Tween({ value, format }: { value: number; format: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const [flash, setFlash] = useState(false);
  const from = useRef(value);
  useEffect(() => {
    if (from.current === value) return;
    if (reducedMotion()) { setShown(value); from.current = value; return; }
    const start = performance.now(), a = from.current, b = value;
    setFlash(true);
    let raf = 0;
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / 700);
      const e = 1 - Math.pow(1 - k, 3);
      setShown(a + (b - a) * e);
      if (k < 1) raf = requestAnimationFrame(tick); else { from.current = b; setTimeout(() => setFlash(false), 400); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <span className={flash ? "flash" : undefined}>{format(shown)}</span>;
}

export function Ticker({ live }: { live: Live | null }) {
  if (!live) return <div className="ticker"><span className="muted">Loading live prices…</span></div>;
  return (
    <div className="ticker" aria-label="Live prices">
      {live.tokens.map((t) => (
        <span key={t.symbol} className="tick">
          <b>{t.symbol}</b>
          <span className="mono">$<Tween value={t.price} format={fmtPrice} /></span>
          {t.change24h !== null && <span className={`mono ${t.change24h >= 0 ? "ok" : "cost"}`}>{t.change24h >= 0 ? "+" : ""}{t.change24h.toFixed(2)}%</span>}
          <Spark data={t.spark} />
        </span>
      ))}
      <a className="attrib" href="https://www.coingecko.com" target="_blank" rel="noreferrer">Data provided by CoinGecko</a>
    </div>
  );
}

/** The hero's live card: what $5,000 paid in each token really fetches when sold, cycling through tokens. */
export function LiveDesk({ live }: { live: Live | null }) {
  const withExit = live?.tokens.filter((t) => t.exit) ?? [];
  const [i, setI] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (reducedMotion()) return;
    const t = setInterval(() => setI((n) => n + 1), 4500);
    const s = setInterval(() => tick((n) => n + 1), 1000);
    return () => { clearInterval(t); clearInterval(s); };
  }, []);
  if (!withExit.length) return <div className="desk"><p className="eyebrow">Live now</p><p className="muted">Quoting live exits…</p></div>;
  // Show the thinnest market first: that's where the hidden cost is.
  const order = [...withExit].sort((a, b) => b.exit!.costPct - a.exit!.costPct);
  const t = order[i % order.length];
  const age = Math.max(0, Math.round((Date.now() - Date.parse(t.exit!.at)) / 1000));
  const lost = t.exit!.usd - t.exit!.soldFor;
  return (
    <div className="desk" aria-live="polite">
      <div className="desk-head"><span className="eyebrow"><i className="dot" />Live now</span><span className="mono muted">quoted {age}s ago</span></div>
      <p className="desk-line">$5,000 paid in <b>{t.symbol}</b> sells for</p>
      <p className="desk-num mono"><Tween value={t.exit!.soldFor} format={(n) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`} /></p>
      <div className="desk-bar"><i style={{ width: `${Math.min(100, t.exit!.costPct * 12)}%` }} /></div>
      <p className="desk-foot mono">
        <span className={t.exit!.costPct >= 2 ? "cost" : "ok"}>−${lost.toFixed(2)} · {t.exit!.costPct.toFixed(2)}% to sell</span>
        <span className="muted">{i % order.length + 1}/{order.length}</span>
      </p>
      <p className="desk-src">Price: Data provided by <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">CoinGecko</a>. Sale: live Jupiter quote into USDC.</p>
    </div>
  );
}
