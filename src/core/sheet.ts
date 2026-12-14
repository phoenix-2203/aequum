// The rate sheet: everything a payout was computed from, hashed so anyone can check it later.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { centsToUsd, parseDecimal, tokenUnitsFor, toSigString, unitsToUi, usdToCents } from "./decimal.js";

import type { Vesting } from "./vesting.js";
import type { Fiat } from "./fiat.js";

export const SHEET_VERSION = 1 as const;
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDC_DECIMALS = 6;
export const DAY = 86_400;

export type Rule = { kind: "spot" } | { kind: "avg"; days: 7 | 30 };

export type PricePoint = [number, number]; // [unix seconds, USD price]

export interface Series {
  /** CoinGecko endpoint the points came from (path only, no key). */
  endpoint: string;
  params: Record<string, string>;
  retrievedAt: string;
  points: PricePoint[];
}

export interface TokenInfo {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  coingeckoId: string | null;
  program: "spl-token" | "token-2022";
  /** Token-2022 transfer fee, if the mint has one. */
  transferFee: { bps: number; maxFee: string } | null;
}

export interface Quote {
  /** Raw token units quoted for sale. */
  inUnits: string;
  /** Raw USDC units the sale would return. */
  outUsdcUnits: string;
  /** Cost of selling against today's spot price (liquidity), in bps (100 bps = 1%). Drives the split. */
  exitCostBps: number;
  /** What the sale returns against the promised dollars, in bps. Includes spot vs rate, so it is shown, not used to size. */
  lossBps: number;
  priceImpactPct: string;
  retrievedAt: string;
  source: "jupiter:/swap/v1/quote";
}

export interface Line {
  recipient: string;
  usdCents: string;
  /** Part of the dollar amount paid in the token. */
  tokenCents: string;
  /** Part paid in USDC. */
  usdcCents: string;
  /** Token units the recipient must end up with. */
  tokenUnits: string;
  /** Units the payer sends (more than tokenUnits only for Token-2022 transfer-fee mints). */
  sendUnits: string;
  usdcUnits: string;
  quote: Quote | null;
}

export interface RateSheet {
  v: typeof SHEET_VERSION;
  app: "aequum";
  createdAt: string;
  payer: string;
  token: TokenInfo;
  rule: Rule;
  /** Closed UTC window the average uses: [from, to). Spot: both equal the price time. */
  window: { from: number; to: number };
  series: Series;
  spot: { usd: string; source: Series };
  /** The payout rate in USD per whole token, 12 significant digits. */
  rateUsd: string;
  /** How far spot is from the rate, in bps (signed: spot above rate is positive). */
  spotGapBps: number;
  exitLimitBps: number;
  lines: Line[];
  totals: { usdCents: string; tokenUnits: string; sendUnits: string; usdcUnits: string };
  attribution: "Data by CoinGecko API";
  /**
   * What the other rate rules gave at pricing time (from the same CoinGecko data), so anyone can see whether
   * the payer chose the rule that paid least. Informational: the rule actually used is `rule`.
   */
  alternatives?: { spot: string; avg7: string; avg30: string };
  /** The reference sale the exit costs are measured against (absent on older sheets: they used CoinGecko spot). */
  poolRef?: PoolRef;
  /** CoinGecko spot vs the pool's price, in bps, recomputable from `poolRef`. */
  poolGapBps?: number;
  /** Quote for selling the whole batch's token part at once: what happens if every recipient sells the same day. */
  batchExit?: Quote;
  /** Optional: the token part of every line is locked in Jupiter Lock on this schedule. Absent means paid at once. */
  vesting?: Vesting;
  /** Optional: the lines were promised in this currency and turned into dollars at its recorded rate. Absent means dollars. */
  fiat?: Fiat;
}

export interface Warning {
  code: "spot_gap" | "exit_loss" | "transfer_fee" | "thin_series" | "pool_gap";
  message: string;
}

/** Closed UTC-day window ending at the start of the day containing `now` (seconds). */
export function avgWindow(nowSec: number, days: number): { from: number; to: number } {
  const to = Math.floor(nowSec / DAY) * DAY;
  return { from: to - days * DAY, to };
}

/** Mean of the prices whose time is inside [from, to). Throws if the window is empty. */
export function meanInWindow(points: PricePoint[], from: number, to: number): number {
  const inside = points.filter(([t]) => t >= from && t < to);
  if (inside.length === 0) throw new Error(`no price points inside the window ${from}..${to}`);
  // Fixed order so the float sum is reproducible.
  const sorted = [...inside].sort((a, b) => a[0] - b[0]);
  let sum = 0;
  for (const [, p] of sorted) sum += p;
  return sum / sorted.length;
}

export function computeRate(rule: Rule, series: Series, window: { from: number; to: number }, spotUsd: number): string {
  if (rule.kind === "spot") return toSigString(spotUsd);
  return toSigString(meanInWindow(series.points, window.from, window.to));
}

export function gapBps(spotUsd: string, rateUsd: string): number {
  const s = Number(spotUsd), r = Number(rateUsd);
  return Math.round(((s - r) / r) * 10_000);
}

/** Token-2022 fee on a transfer of `amount` raw units. */
export function transferFee(amount: bigint, fee: { bps: number; maxFee: string }): bigint {
  const raw = (amount * BigInt(fee.bps) + 9_999n) / 10_000n; // ceil, as the program does
  const max = BigInt(fee.maxFee);
  return raw > max ? max : raw;
}

/** Smallest amount to send so that the recipient receives at least `net` after the fee. */
export function grossUp(net: bigint, fee: { bps: number; maxFee: string } | null): bigint {
  if (!fee || fee.bps === 0) return net;
  if (fee.bps >= 10_000) throw new Error("transfer fee of 100% or more");
  let g = (net * 10_000n + BigInt(10_000 - fee.bps) - 1n) / BigInt(10_000 - fee.bps);
  while (g - transferFee(g, fee) < net) g += 1n;
  while (g > net && g - 1n - transferFee(g - 1n, fee) >= net) g -= 1n;
  return g;
}

/** Loss in bps of selling for `outUsdcUnits` something worth `tokenCents` at the payout rate. */
export function lossBps(tokenCents: bigint, outUsdcUnits: bigint): number {
  const value = tokenCents * 10_000n; // cents -> USDC raw units (6 decimals)
  if (value === 0n) return 0;
  if (outUsdcUnits >= value) return 0;
  return Number(((value - outUsdcUnits) * 10_000n + value - 1n) / value);
}

/** Raw USDC units (6 decimals) that `units` of a token are worth at `spotUsd`, rounded down. */
export function spotValueUsdcUnits(units: bigint, decimals: number, spotUsd: string): bigint {
  const { int, scale } = parseDecimal(spotUsd);
  return (units * int * 1_000_000n) / (10n ** BigInt(decimals) * 10n ** BigInt(scale));
}

/**
 * A tiny reference sale (about $10) that shows the price the pool itself pays. Selling costs are measured
 * against it, so a gap between CoinGecko and the pool isn't mistaken for the cost of selling a large amount.
 */
export interface PoolRef { inUnits: string; outUsdcUnits: string; retrievedAt: string }

/** Raw USDC units that `units` are worth at the pool's own price, from the reference sale. Rounded down. */
export function poolValueUsdcUnits(units: bigint, ref: PoolRef): bigint {
  return (units * BigInt(ref.outUsdcUnits)) / BigInt(ref.inUnits);
}

/** How far CoinGecko spot sits above (+) or below (-) the pool's price, in bps. */
export function poolGapBps(units: bigint, decimals: number, spotUsd: string, ref: PoolRef): number {
  const atSpot = spotValueUsdcUnits(units, decimals, spotUsd);
  const atPool = poolValueUsdcUnits(units, ref);
  return atPool === 0n ? 0 : Number(((atSpot - atPool) * 10_000n) / atPool);
}

/** Value used to measure the exit: the pool's price when a reference sale was recorded, else CoinGecko spot. */
export function exitValueUsdcUnits(units: bigint, sheet: { token: { decimals: number }; spot: { usd: string }; poolRef?: PoolRef }): bigint {
  return sheet.poolRef ? poolValueUsdcUnits(units, sheet.poolRef) : spotValueUsdcUnits(units, sheet.token.decimals, sheet.spot.usd);
}

/** Cost in bps of selling for `outUsdcUnits` something worth `valueUsdcUnits` at spot. */
export function exitCostBps(valueUsdcUnits: bigint, outUsdcUnits: bigint): number {
  if (valueUsdcUnits === 0n || outUsdcUnits >= valueUsdcUnits) return 0;
  return Number(((valueUsdcUnits - outUsdcUnits) * 10_000n + valueUsdcUnits - 1n) / valueUsdcUnits);
}

export interface LineInput {
  recipient: string;
  usd: string;
  /** Dollars of this line to pay in the token; the rest goes in USDC. Defaults to all of it. */
  tokenUsd?: string;
}

/** Turn dollar lines into exact token and USDC amounts at a fixed rate. */
export function buildLines(inputs: LineInput[], rateUsd: string, token: TokenInfo): Line[] {
  return inputs.map((l) => {
    const usdCents = usdToCents(l.usd);
    const tokenCents = l.tokenUsd === undefined ? usdCents : usdToCents(l.tokenUsd);
    if (tokenCents > usdCents) throw new Error(`token part ${l.tokenUsd} is more than the line total ${l.usd}`);
    const usdcCents = usdCents - tokenCents;
    const tokenUnits = tokenCents === 0n ? 0n : tokenUnitsFor(tokenCents, rateUsd, token.decimals);
    return {
      recipient: l.recipient,
      usdCents: usdCents.toString(),
      tokenCents: tokenCents.toString(),
      usdcCents: usdcCents.toString(),
      tokenUnits: tokenUnits.toString(),
      sendUnits: grossUp(tokenUnits, token.transferFee).toString(),
      usdcUnits: (usdcCents * 10_000n).toString(),
      quote: null,
    };
  });
}

export function totals(lines: Line[]): RateSheet["totals"] {
  const sum = (k: keyof Line) => lines.reduce((a, l) => a + BigInt(l[k] as string), 0n).toString();
  return { usdCents: sum("usdCents"), tokenUnits: sum("tokenUnits"), sendUnits: sum("sendUnits"), usdcUnits: sum("usdcUnits") };
}

export function warnings(sheet: RateSheet, spotGapLimitBps = 1_000): Warning[] {
  const w: Warning[] = [];
  if (Math.abs(sheet.spotGapBps) > spotGapLimitBps)
    w.push({ code: "spot_gap", message: `Spot is ${(sheet.spotGapBps / 100).toFixed(2)}% from the ${ruleLabel(sheet.rule)} rate. Someone may be moving the price.` });
  for (const l of sheet.lines)
    if (l.quote && l.quote.exitCostBps > sheet.exitLimitBps)
      w.push({ code: "exit_loss", message: `Selling the token part for ${short(l.recipient)} costs ${(l.quote.exitCostBps / 100).toFixed(2)}% of its value right now.` });
  if (sheet.poolGapBps !== undefined && Math.abs(sheet.poolGapBps) > sheet.exitLimitBps)
    w.push({ code: "pool_gap", message: `CoinGecko spot is ${(Math.abs(sheet.poolGapBps) / 100).toFixed(2)}% ${sheet.poolGapBps > 0 ? "above" : "below"} what the pool pays right now. Recipients feel that gap even on a small sale; it isn't a cost of size, so the split doesn't move it to USDC.` });
  if (sheet.batchExit && sheet.batchExit.exitCostBps > sheet.exitLimitBps)
    w.push({ code: "exit_loss", message: `If every recipient sells on the same day, the token part of this batch loses ${(sheet.batchExit.exitCostBps / 100).toFixed(2)}% of its value.` });
  if (sheet.token.transferFee)
    w.push({ code: "transfer_fee", message: `${sheet.token.symbol} charges a ${(sheet.token.transferFee.bps / 100).toFixed(2)}% transfer fee. Amounts are grossed up so recipients still get the full value.` });
  if (sheet.rule.kind === "avg" && sheet.series.points.filter(([t]) => t >= sheet.window.from && t < sheet.window.to).length < sheet.rule.days)
    w.push({ code: "thin_series", message: "Fewer price points than days in the window. The average rests on little data." });
  return w;
}

export function ruleLabel(r: Rule): string {
  return r.kind === "spot" ? "spot" : `${r.days}-day average`;
}

export function short(a: string): string {
  return `${a.slice(0, 4)}…${a.slice(-4)}`;
}

/** JSON with object keys sorted at every level, so the same sheet always hashes the same. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

export function sheetHash(sheet: RateSheet): string {
  return bytesToHex(sha256(new TextEncoder().encode(canonicalJson(sheet))));
}

/** Memo written into each payout transaction: the sheet hash and which lines (1-based, inclusive) it pays. */
export function memoText(hash: string, first: number, last: number): string {
  return `aequum:v1:${hash}:${first}-${last}`;
}

export function parseMemo(s: string): { hash: string; first: number; last: number } | null {
  const m = /aequum:v1:([0-9a-f]{64}):(\d+)-(\d+)/.exec(s);
  if (!m) return null;
  const first = Number(m[2]), last = Number(m[3]);
  if (first < 1 || last < first) return null;
  return { hash: m[1], first, last };
}

/** Split lines into transaction-sized chunks. 8 fits with account creation (measured: 1,177 of 1,232 bytes). */
export function chunkLines<T>(lines: T[], perTx: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < lines.length; i += perTx) out.push(lines.slice(i, i + perTx));
  return out;
}

export { centsToUsd, unitsToUi };
