// Live figures for the home page: real prices, 7-day history and the real cost of selling $5,000 now.
// Cached so a busy page costs CoinGecko a handful of calls a minute.
import { tokenUnitsFor, toSigString } from "../core/decimal.js";
import { exitCostBps, poolGapBps, poolValueUsdcUnits, spotValueUsdcUnits, USDC_MINT, type PoolRef } from "../core/sheet.js";
import { quoteSell } from "./chain.js";
import { sizeLeg } from "../core/split.js";
import { coingeckoGet } from "./coingecko.js";

export const LIVE_TOKENS = [
  { symbol: "JUP", id: "jupiter-exchange-solana", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", decimals: 6 },
  { symbol: "BONK", id: "bonk", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimals: 5 },
  { symbol: "WIF", id: "dogwifcoin", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", decimals: 6 },
  { symbol: "AGENC", id: "agenc", mint: "5yC9BM8KUsJTPbWPLfA2N8qH1s9V8DQ3Vcw1G6Jdpump", decimals: 6 },
  { symbol: "PENGUIN", id: "nietzschean-penguin", mint: "8Jx8AAHj86wbQgUTjGuj6GTTL5Ps3cqxKRTvpaJApump", decimals: 6 },
] as const;

export const LIVE_SIZE_CENTS = 500_000n; // $5,000

export interface LiveToken {
  symbol: string;
  mint: string;
  price: number;
  change24h: number | null;
  spark: number[];
  exit: { usd: number; soldFor: number; costPct: number; at: string } | null;
}
export interface Live { updatedAt: string; tokens: LiveToken[]; errors: string[] }

let prices: { at: number; data: Record<string, { usd: number; usd_24h_change?: number }> } | null = null;
const sparks = new Map<string, { at: number; data: number[] }>();
const exits = new Map<string, { at: number; data: LiveToken["exit"] }>();
// Sized for a free Demo key (10,000 calls a month): at most about 18 CoinGecko calls an hour, however many visitors.
const PRICE_TTL = 5 * 60_000, SPARK_TTL = 60 * 60_000, EXIT_TTL = 5 * 60_000;
let inflight: Promise<Live> | null = null;

async function refresh(): Promise<Live> {
  const now = Date.now();
  const errors: string[] = [];
  if (!prices || now - prices.at > PRICE_TTL) {
    try {
      const data = await coingeckoGet<Record<string, { usd: number; usd_24h_change?: number }>>("/simple/price", {
        ids: LIVE_TOKENS.map((t) => t.id).join(","), vs_currencies: "usd", include_24hr_change: "true", precision: "full",
      });
      prices = { at: now, data };
    } catch (e) { errors.push((e as Error).message); }
  }
  for (const t of LIVE_TOKENS) {
    const s = sparks.get(t.id);
    if (!s || now - s.at > SPARK_TTL) {
      try {
        const d = await coingeckoGet<{ prices: [number, number][] }>(`/coins/${t.id}/market_chart`, { vs_currency: "usd", days: "7" });
        // Keep about 4 points a day: enough for a sparkline, small to send.
        const pts = d.prices.map(([, p]) => p).filter((_, i, a) => i % Math.max(1, Math.floor(a.length / 28)) === 0);
        sparks.set(t.id, { at: now, data: pts });
      } catch (e) { errors.push((e as Error).message); }
    }
    const price = prices?.data[t.id]?.usd;
    const ex = exits.get(t.id);
    if (price && (!ex || now - ex.at > EXIT_TTL)) {
      try {
        const rate = toSigString(price);
        const units = tokenUnitsFor(LIVE_SIZE_CENTS, rate, t.decimals);
        const q = await quoteSell(t.mint, units, USDC_MINT);
        const value = spotValueUsdcUnits(units, t.decimals, rate);
        exits.set(t.id, { at: now, data: { usd: 5000, soldFor: Number(q.outAmount) / 1e6, costPct: exitCostBps(value, BigInt(q.outAmount)) / 100, at: new Date().toISOString() } });
      } catch (e) { errors.push((e as Error).message); }
    }
  }
  return {
    updatedAt: new Date(prices?.at ?? now).toISOString(),
    tokens: LIVE_TOKENS.flatMap((t) => {
      const p = prices?.data[t.id];
      if (!p) return [];
      return [{ symbol: t.symbol, mint: t.mint, price: p.usd, change24h: p.usd_24h_change ?? null, spark: sparks.get(t.id)?.data ?? [], exit: exits.get(t.id)?.data ?? null }];
    }),
    errors: [...new Set(errors)],
  };
}

/** One refresh at a time; everyone else gets the same answer. */
export function live(): Promise<Live> {
  if (!inflight) inflight = refresh().finally(() => { inflight = null; });
  return inflight;
}


// The landing page's calculator: for a preset token and a dollar amount, what the payout is in tokens,
// what it fetches if sold now, and how much could safely go out in the token at a 2% limit.
// Uses the cached CoinGecko price, so each estimate costs Jupiter quotes only.
const estimates = new Map<string, { at: number; data: Estimate }>();
const EST_TTL = 60_000;
export interface Estimate {
  symbol: string; usd: number; price: number; tokens: number;
  /** What selling it all now returns, and its loss against the promise (includes any CoinGecko-vs-pool gap). */
  soldFor: number; lossPct: number;
  /** Cost of selling this size against the pool's own price: what the split limit is measured on. */
  costPct: number;
  /** CoinGecko spot vs the pool's price, in percent. */
  gapPct: number;
  safeUsd: number; limitPct: number; at: string;
}

/** A ~$10 reference sale per token, cached briefly: the pool's own price that selling costs are measured against. */
const refs = new Map<string, { at: number; ref: PoolRef }>();
async function poolRef(t: (typeof LIVE_TOKENS)[number], rate: string): Promise<PoolRef> {
  // Taken fresh with every estimate and curve, like their other quotes: a stale baseline would shift every figure.
  const hit = refs.get(t.symbol);
  if (hit && Date.now() - hit.at < 5_000) return hit.ref;
  const units = tokenUnitsFor(1_000n, rate, t.decimals);
  const q = await quoteSell(t.mint, units, USDC_MINT);
  const ref = { inUnits: units.toString(), outUsdcUnits: q.outAmount, retrievedAt: new Date().toISOString() };
  refs.set(t.symbol, { at: Date.now(), ref });
  return ref;
}

export async function estimate(symbol: string, usd: number): Promise<Estimate> {
  const t = LIVE_TOKENS.find((x) => x.symbol === symbol.toUpperCase());
  if (!t) throw new Error(`calculator tokens are ${LIVE_TOKENS.map((x) => x.symbol).join(", ")}`);
  if (!(usd >= 1 && usd <= 1_000_000)) throw new Error("amount must be between $1 and $1,000,000");
  const cents = BigInt(Math.round(usd * 100));
  const key = `${t.symbol}:${cents}`;
  const hit = estimates.get(key);
  if (hit && Date.now() - hit.at < EST_TTL) return hit.data;
  await live(); // make sure the price is fresh enough
  const price = prices?.data[t.id]?.usd;
  if (!price) throw new Error("no price right now: try again in a minute");
  const rate = toSigString(price);
  // Same sizing routine as the app (one line, 2% limit, against the pool's own price), so the two agree.
  const ref = await poolRef(t, rate);
  const quoteAt = async (c: bigint) => {
    const units = tokenUnitsFor(c, rate, t.decimals);
    const q = await quoteSell(t.mint, units, USDC_MINT);
    return { units, out: BigInt(q.outAmount), exitCostBps: exitCostBps(poolValueUsdcUnits(units, ref), BigInt(q.outAmount)) };
  };
  const limitBps = 200;
  const sized = await sizeLeg([cents], limitBps, true, quoteAt);
  const full = sized.ladder.at(-1)!.quote;
  const data: Estimate = {
    symbol: t.symbol, usd, price, tokens: Number(full.units) / 10 ** t.decimals,
    soldFor: Number(full.out) / 1e6, lossPct: Math.max(0, (usd - Number(full.out) / 1e6) / usd) * 100,
    costPct: full.exitCostBps / 100, gapPct: poolGapBps(BigInt(ref.inUnits), t.decimals, rate, ref) / 100,
    safeUsd: Number(sized.parts[0]) / 100, limitPct: limitBps / 100,
    at: new Date().toISOString(),
  };
  estimates.set(key, { at: Date.now(), data });
  if (estimates.size > 500) estimates.clear();
  return data;
}

// Exit-cost curve for the landing chart: what selling costs at several sizes, from live Jupiter quotes.
export const CURVE_SIZES = [500, 1_000, 2_500, 5_000, 10_000, 25_000, 50_000];
const curves = new Map<string, { at: number; data: Curve }>();
const CURVE_TTL = 10 * 60_000;
export interface Curve { symbol: string; points: { usd: number; costPct: number; soldFor: number }[]; at: string }

export async function curve(symbol: string): Promise<Curve> {
  const t = LIVE_TOKENS.find((x) => x.symbol === symbol.toUpperCase());
  if (!t) throw new Error(`chart tokens are ${LIVE_TOKENS.map((x) => x.symbol).join(", ")}`);
  const hit = curves.get(t.symbol);
  if (hit && Date.now() - hit.at < CURVE_TTL) return hit.data;
  await live();
  const price = prices?.data[t.id]?.usd;
  if (!price) throw new Error("no price right now: try again in a minute");
  const rate = toSigString(price);
  const ref = await poolRef(t, rate);
  const points: Curve["points"] = [];
  for (const usd of CURVE_SIZES) {
    const units = tokenUnitsFor(BigInt(usd * 100), rate, t.decimals);
    const q = await quoteSell(t.mint, units, USDC_MINT);
    points.push({ usd, soldFor: Number(q.outAmount) / 1e6, costPct: exitCostBps(poolValueUsdcUnits(units, ref), BigInt(q.outAmount)) / 100 });
    await new Promise((r) => setTimeout(r, 200));
  }
  const data = { symbol: t.symbol, points, at: new Date().toISOString() };
  curves.set(t.symbol, { at: Date.now(), data });
  return data;
}
