import { useEffect, useRef, useState, type ReactNode } from "react";

export interface LiveToken {
  symbol: string; mint: string; price: number; change24h: number | null; spark: number[];
  exit: { usd: number; soldFor: number; costPct: number; at: string } | null;
}
export interface Live { updatedAt: string; tokens: LiveToken[]; errors: string[] }

export const TOKEN_COLORS: Record<string, string> = { JUP: "#1a7f4b", BONK: "#c98a00", WIF: "#8a5a3c", AGENC: "#6d4fa8", PENGUIN: "#2846ff" };

/** The mark: two squares of exactly the same size. The solid one is the token, the open one the dollar: different form, equal value. */
export function Mark({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden>
      <path d="M6 30h40v40H6z" fill="var(--primary)" />
      <path d="M54 30h40v40H54zM63 39v22h22V39z" fill="var(--ink)" fillRule="evenodd" />
    </svg>
  );
}

const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export type Theme = "light" | "dark";
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme as Theme) || "light");
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("aequum-theme", theme); } catch { /* storage may be blocked */ }
  }, [theme]);
  return [theme, () => setTheme((t) => (t === "light" ? "dark" : "light"))];
}

export function ThemeToggle() {
  const [theme, toggle] = useTheme();
  return (
    <button className="theme-btn" onClick={toggle} aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"} title={theme === "light" ? "Dark mode" : "Light mode"}>
      {theme === "light" ? <Icon name="moon" /> : <Icon name="sun" />}
    </button>
  );
}

const PATHS: Record<string, ReactNode> = {
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  minus: <path d="M6 12h12" />,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  moon: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />,
  gift: <><rect x="3" y="8" width="18" height="4" rx="1" /><path d="M5 12v8h14v-8M12 8v12M12 8c-2-4-6-4-6-1.5S9 8 12 8zm0 0c2-4 6-4 6-1.5S15 8 12 8z" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.8c1.8.8 3 2.6 3.5 5.2" /></>,
  megaphone: <path d="M3 10v4h3l8 5V5L6 10H3zM17 9a4 4 0 0 1 0 6" />,
  vault: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="12" cy="12" r="3.5" /><path d="M12 8.5V7M15.5 12H17M7 20v1.5M17 20v1.5" /></>,
  code: <path d="M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16" />,
  receipt: <path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3" />,
  bolt: <path d="M13 2L4 14h7l-1 8 9-12h-7z" />,
  shield: <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />,
  github: <path d="M9 19c-4 1.5-4-2-6-2.5M15 22v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.3 4.3 0 0 0-.1-3.2s-1-.3-3.4 1.3a11.6 11.6 0 0 0-6 0C6.8 2.8 5.8 3.1 5.8 3.1a4.3 4.3 0 0 0-.1 3.2A4.6 4.6 0 0 0 4.4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V22" />,
};

export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {PATHS[name]}
    </svg>
  );
}

export function Spark({ data, width = 60, height = 18 }: { data: number[]; width?: number; height?: number }) {
  if (data.length < 2) return <svg width={width} height={height} aria-hidden />;
  const min = Math.min(...data), max = Math.max(...data), span = max - min || 1;
  const d = data.map((v, i) => `${i ? "L" : "M"}${((i / (data.length - 1)) * width).toFixed(1)} ${(height - 1 - ((v - min) / span) * (height - 2)).toFixed(1)}`).join("");
  const up = data[data.length - 1] >= data[0];
  return <svg width={width} height={height} aria-hidden><path d={d} fill="none" stroke={up ? "var(--good)" : "var(--bad)"} strokeWidth="1.5" /></svg>;
}

export function fmtPrice(p: number): string {
  if (p >= 1) return p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const digits = Math.max(2, -Math.floor(Math.log10(p)) + 3);
  return p.toFixed(Math.min(digits, 12));
}
export const usd = (n: number, d = 2) => `$${n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;

/** Poll the live endpoint once a minute; the server caches, so this is cheap. */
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

/** A number that eases to its new value, with a brief highlight, so live changes read as motion. */
export function Tween({ value, format }: { value: number; format: (n: number) => string }) {
  const [shown, setShown] = useState(value);
  const [flash, setFlash] = useState(false);
  const from = useRef(value);
  useEffect(() => {
    if (from.current === value) return;
    if (reduced()) { setShown(value); from.current = value; return; }
    const start = performance.now(), a = from.current, b = value;
    setFlash(true);
    let raf = 0;
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / 650);
      setShown(a + (b - a) * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(tick); else { from.current = b; setTimeout(() => setFlash(false), 500); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <span className={flash ? "flash" : undefined}>{format(shown)}</span>;
}

export function Ticker({ live }: { live: Live | null }) {
  const items = live?.tokens ?? [];
  const row = (k: string) => items.map((t) => (
    <span key={k + t.symbol} className="tick" aria-hidden={k === "b" || undefined}>
      <b>{t.symbol}</b>
      <span className="mono">$<Tween value={t.price} format={fmtPrice} /></span>
      {t.change24h !== null && <span className={`mono ${t.change24h >= 0 ? "good" : "bad"}`}>{t.change24h >= 0 ? "+" : ""}{t.change24h.toFixed(2)}%</span>}
      <Spark data={t.spark} />
    </span>
  ));
  return (
    <div className="ticker" aria-label="Live prices">
      <div className="wrap ticker-in">
        <span className="tag"><i className="dot" /> Live</span>
        <div className="marquee-wrap">
          {!live ? <span className="muted">Loading live prices…</span> : <div className="marquee">{row("a")}{row("b")}</div>}
        </div>
        <a className="attrib" href="https://www.coingecko.com" target="_blank" rel="noreferrer">Data provided by CoinGecko</a>
      </div>
    </div>
  );
}

/** Adds .in to every .reveal element as it scrolls into view. */
export function useReveal(dep: unknown) {
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>(".reveal:not(.in)"));
    if (reduced() || typeof IntersectionObserver === "undefined") { els.forEach((e) => e.classList.add("in")); return; }
    const io = new IntersectionObserver((entries) => entries.forEach((en) => {
      if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); }
    }), { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [dep]);
}

/** Counts up to a number the first time it scrolls into view. */
export function CountUp({ to, suffix = "" }: { to: number; suffix?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [n, setN] = useState(reduced() ? to : 0);
  useEffect(() => {
    if (reduced()) return;
    const el = ref.current!;
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      io.disconnect();
      const start = performance.now();
      const tick = (now: number) => {
        const k = Math.min(1, (now - start) / 1100);
        setN(Math.round(to * (1 - Math.pow(1 - k, 3))));
        if (k < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, [to]);
  return <span ref={ref}>{n}{suffix}</span>;
}

/** Save text as a file in the browser. */
export function download(name: string, text: string, type = "text/csv") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
