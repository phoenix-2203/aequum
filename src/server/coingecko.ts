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

/** USDC's price in a currency and in USD right now: their ratio is the currency's units per dollar. */
export async function fxRate(code: string): Promise<{ local: number; usd: number; series: Series & { usd: number; local: number } }> {
  const retrievedAt = new Date().toISOString();
  const params = { ids: "usd-coin", vs_currencies: `${code},usd`, precision: "full", include_last_updated_at: "true" };
  const d = await get<Record<string, Record<string, number>>>("/simple/price", params);
  const p = d["usd-coin"];
  const local = p?.[code], usd = p?.usd;
  if (!local || !usd) throw new DataError(`CoinGecko has no USDC price in ${code.toUpperCase()}`);
  const at = p.last_updated_at ?? Math.floor(Date.now() / 1000);
  return { local, usd, series: { endpoint: "/simple/price", params, retrievedAt, points: [[at, local]], usd, local } };
}

/** USDC's price history in a currency around a moment, to check a recorded exchange rate. */
export async function fxHistory(code: string, from: number, to: number): Promise<Series> {
  const path = "/coins/usd-coin/market_chart/range";
  const params = { vs_currency: code, from: String(from), to: String(to), precision: "full" };
  const d = await get<{ prices: [number, number][] }>(path, params);
  return { endpoint: path, params, retrievedAt: new Date().toISOString(), points: d.prices.map(([ms, p]) => [Math.floor(ms / 1000), p]) };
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

export interface TokenHit { symbol: string; name: string; mint: string; rank: number | null; coingeckoId: string }
type SearchCoin = { id: string; name: string; symbol: string; market_cap_rank: number | null };

/** Search results that have a Solana mint, best-ranked first (CoinGecko's own order breaks ties). */
export function joinSearch(coins: SearchCoin[], solana: Map<string, string>, limit = 8): TokenHit[] {
  return coins
    .map((c, i) => ({ c, i, mint: solana.get(c.id) }))
    .filter((x) => x.mint)
    .sort((a, b) => (a.c.market_cap_rank ?? 1e9) - (b.c.market_cap_rank ?? 1e9) || a.i - b.i)
    .slice(0, limit)
    .map(({ c, mint }) => ({ symbol: c.symbol.toUpperCase(), name: c.name, mint: mint!, rank: c.market_cap_rank ?? null, coingeckoId: c.id }));
}

// Coin id -> Solana mint, from one /coins/list call a day (about 4 MB), so a search costs one /search call.
let solanaIds: { at: number; map: Map<string, string> } | null = null;
let solanaInflight: Promise<Map<string, string>> | null = null;
async function solanaMap(): Promise<Map<string, string>> {
  if (solanaIds && Date.now() - solanaIds.at < 86_400_000) return solanaIds.map;
  solanaInflight ??= get<{ id: string; platforms?: Record<string, string | null> }[]>("/coins/list", { include_platform: "true" })
    .then((list) => {
      const map = new Map(list.filter((c) => c.platforms?.solana).map((c) => [c.id, c.platforms!.solana!.trim()]));
      solanaIds = { at: Date.now(), map };
      return map;
    })
    .finally(() => { solanaInflight = null; });
  return solanaInflight;
}
const searches = new Map<string, { at: number; hits: TokenHit[] }>();

/** Find Solana tokens by name or symbol. The pick still goes through the lookalike guard when it's priced. */
export async function searchTokens(query: string): Promise<TokenHit[]> {
  const q = query.trim().toLowerCase();
  if (q.length < 2 || q.length > 40) throw new DataError("search for 2 to 40 characters", 400);
  const hit = searches.get(q);
  if (hit && Date.now() - hit.at < 600_000) return hit.hits;
  const [found, map] = await Promise.all([get<{ coins: SearchCoin[] }>("/search", { query: q }), solanaMap()]);
  const hits = joinSearch(found.coins ?? [], map);
  if (searches.size > 2_000) searches.clear(); // a cache only: clearing it costs a refetch, never a limit
  searches.set(q, { at: Date.now(), hits });
  return hits;
}
