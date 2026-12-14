// CoinGecko API client. The key stays on the server and is never written into a sheet or a response.
import type { PricePoint, Series } from "../core/sheet.js";

const PLAN = (process.env.COINGECKO_PLAN ?? "demo").toLowerCase();
const KEY = process.env.COINGECKO_API_KEY ?? "";
const BASE = PLAN === "pro" ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
const HEADER = PLAN === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key";

export class DataError extends Error {
  constructor(message: string, readonly status = 502) { super(message); }
}

export function coingeckoConfig() {
  return { plan: PLAN, base: BASE, hasKey: KEY.length > 0 };
}

export async function coingeckoGet<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  return get<T>(path, params);
}

async function get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const headers: Record<string, string> = { accept: "application/json" };
  if (KEY) headers[HEADER] = KEY;
  let res!: Response;
  // Without a key the public API allows only a few calls a minute: wait and retry instead of failing.
  const waits = KEY ? [2_000, 5_000] : [8_000, 20_000, 35_000];
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      throw new DataError(`CoinGecko unreachable: ${(e as Error).message}`);
    }
    if (res.status !== 429 || attempt >= waits.length) break;
    const retryAfter = Number(res.headers.get("retry-after"));
    await new Promise((r) => setTimeout(r, retryAfter > 0 && retryAfter < 60 ? retryAfter * 1000 : waits[attempt]));
  }
  if (res.status === 429) throw new DataError("CoinGecko rate limit hit (429). No price, no payout: try again in a minute.", 503);
  if (res.status === 404) throw new DataError(`CoinGecko has no data at ${path}`, 404);
  if (res.status === 401) throw new DataError("CoinGecko needs an API key for this data. Set COINGECKO_API_KEY.", 503);
  if (!res.ok) throw new DataError(`CoinGecko ${res.status} at ${path}`);
  return (await res.json()) as T;
}

export interface CoinRef { coingeckoId: string | null; symbol: string; name: string }

/** Find the CoinGecko coin for a Solana mint. Falls back to onchain token data for unlisted tokens. */
export async function lookupMint(mint: string): Promise<CoinRef> {
  try {
    const c = await get<{ id: string; symbol: string; name: string; detail_platforms?: Record<string, { contract_address?: string }> }>(
      `/coins/solana/contract/${mint}`,
    );
    // Guard against lookalikes: the coin must list exactly this mint on Solana.
    if (c.detail_platforms?.solana?.contract_address !== mint)
      throw new DataError(`CoinGecko coin ${c.id} does not list ${mint} as its Solana address`, 409);
    return { coingeckoId: c.id, symbol: c.symbol.toUpperCase(), name: c.name };
  } catch (e) {
    if (!(e instanceof DataError) || e.status !== 404) throw e;
  }
  const t = await get<{ data: { attributes: { symbol: string; name: string } } }>(`/onchain/networks/solana/tokens/${mint}`);
  return { coingeckoId: null, symbol: t.data.attributes.symbol, name: t.data.attributes.name };
}

export async function spotPrice(mint: string, coingeckoId: string | null): Promise<{ usd: number; series: Series }> {
  const retrievedAt = new Date().toISOString();
  if (coingeckoId) {
    const params = { ids: coingeckoId, vs_currencies: "usd", precision: "full", include_last_updated_at: "true" };
    const d = await get<Record<string, { usd?: number; last_updated_at?: number }>>("/simple/price", params);
    const p = d[coingeckoId];
    if (!p?.usd) throw new DataError(`no USD price for ${coingeckoId}`);
    return { usd: p.usd, series: { endpoint: "/simple/price", params, retrievedAt, points: [[p.last_updated_at ?? Math.floor(Date.now() / 1000), p.usd]] } };
  }
  const path = `/onchain/simple/networks/solana/token_price/${mint}`;
  const d = await get<{ data: { attributes: { token_prices: Record<string, string> } } }>(path);
  const usd = Number(d.data.attributes.token_prices[mint]);
  if (!(usd > 0)) throw new DataError(`no onchain USD price for ${mint}`);
  return { usd, series: { endpoint: path, params: {}, retrievedAt, points: [[Math.floor(Date.now() / 1000), usd]] } };
}

/** Price history covering [from, to). Listed coins: aggregated hourly prices. Unlisted: daily closes of the deepest pool. */
export async function priceHistory(mint: string, coingeckoId: string | null, from: number, to: number): Promise<Series> {
  const retrievedAt = new Date().toISOString();
  if (coingeckoId) {
    const path = `/coins/${coingeckoId}/market_chart/range`;
    const params = { vs_currency: "usd", from: String(from), to: String(to), precision: "full" };
    const d = await get<{ prices: [number, number][] }>(path, params);
    const points: PricePoint[] = d.prices.map(([ms, p]) => [Math.floor(ms / 1000), p]);
    return { endpoint: path, params, retrievedAt, points };
  }
  const pool = await deepestPool(mint);
  const days = Math.ceil((to - from) / 86_400);
  const path = `/onchain/networks/solana/pools/${pool}/ohlcv/day`;
  const params = { aggregate: "1", before_timestamp: String(to), limit: String(days + 1), currency: "usd", token: mint };
  const d = await get<{ data: { attributes: { ohlcv_list: [number, number, number, number, number, number][] } } }>(path, params);
  // [start, open, high, low, close, volume]; use the close of each closed day.
  const points: PricePoint[] = d.data.attributes.ohlcv_list.map((c) => [c[0], c[4]]);
  return { endpoint: path, params, retrievedAt, points };
}

export interface PoolInfo { address: string; name: string; reserveUsd: number; dex: string }

export async function pools(mint: string): Promise<PoolInfo[]> {
  const d = await get<{ data: { attributes: { address: string; name: string; reserve_in_usd: string }; relationships: { dex: { data: { id: string } } } }[] }>(
    `/onchain/networks/solana/tokens/${mint}/pools`, { page: "1" },
  );
  return d.data
    .map((p) => ({ address: p.attributes.address, name: p.attributes.name, reserveUsd: Number(p.attributes.reserve_in_usd), dex: p.relationships.dex.data.id }))
    .sort((a, b) => b.reserveUsd - a.reserveUsd);
}

async function deepestPool(mint: string): Promise<string> {
  const ps = await pools(mint);
  if (!ps.length) throw new DataError(`CoinGecko lists no pools for ${mint}`, 404);
  return ps[0].address;
}

/**
 * Prices for a Solana mint looked up by its address, not by a coin id, so a sheet can't borrow another coin's
 * prices. Same data as /coins/{id}/market_chart/range for the coin that lists this mint.
 */
export async function historyByMint(mint: string, from: number, to: number): Promise<Series> {
  const path = `/coins/solana/contract/${mint}/market_chart/range`;
  const params = { vs_currency: "usd", from: String(from), to: String(to), precision: "full" };
  const d = await get<{ prices: [number, number][] }>(path, params);
  return { endpoint: path, params, retrievedAt: new Date().toISOString(), points: d.prices.map(([ms, p]) => [Math.floor(ms / 1000), p]) };
}
