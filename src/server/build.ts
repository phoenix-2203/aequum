// Build a rate sheet: price the token from CoinGecko, quote the exit on Jupiter, size each payout.
import { PublicKey } from "@solana/web3.js";
import { centsToUsd, tokenUnitsFor, toSigString, usdToCents } from "../core/decimal.js";
import {
  avgWindow, buildLines, meanInWindow, poolGapBps, poolValueUsdcUnits, type PoolRef, computeRate, exitCostBps, gapBps, lossBps, spotValueUsdcUnits, SHEET_VERSION, sheetHash, totals, USDC_MINT, warnings,
  type Line, type LineInput, type Quote, type RateSheet, type Rule, type Series, type TokenInfo, type Warning,
} from "../core/sheet.js";
import { amounts, scheduleFor, type VestingChoice } from "../core/vesting.js";
import { sizeLeg } from "../core/split.js";
import { fxRate, lookupMint, priceHistory, spotPrice, DataError } from "./coingecko.js";
import { centsFor, isCurrency, perUsdFrom, toMinor, type CurrencyCode, type Fiat } from "../core/fiat.js";
import { mintFacts, quoteSell } from "./chain.js";

export interface BuildRequest {
  payer: string;
  mint: string;
  rule: Rule;
  /** Largest acceptable loss from selling the token part, in bps. Default 200 (2%). */
  exitLimitBps?: number;
  /** Pay only the safe part in the token and the rest in USDC. */
  split?: boolean;
  /** Lock the token part in Jupiter Lock instead of sending it at once. */
  vesting?: VestingChoice | null;
  /** Promise the lines in this currency instead of dollars (CoinGecko's code, e.g. "ngn", "eur"). */
  currency?: string;
  /** Each line's promise: `usd` in dollars, or `amount` in `currency`. */
  lines: { recipient: string; usd?: string; amount?: string }[];
}

export interface BuildResult { sheet: RateSheet; hash: string; warnings: Warning[]; ladder: { usd: string; exitCostPct: string }[] }

const MAX_LINES = 50;
const MAX_LINE_USD = 1_000_000n * 100n;

function checkAddress(a: string, what: string): string {
  try {
    return new PublicKey(a.trim()).toBase58();
  } catch {
    throw new DataError(`${what} is not a valid Solana address: "${a}"`, 400);
  }
}

export function validate(req: BuildRequest): BuildRequest {
  if (!req || typeof req !== "object") throw new DataError("missing request body", 400);
  const payer = checkAddress(req.payer, "payer");
  const mint = checkAddress(req.mint, "token mint");
  if (mint === USDC_MINT) throw new DataError("the token is USDC already: no rate needed", 400);
  const rule: Rule =
    req.rule?.kind === "spot" ? { kind: "spot" }
    : req.rule?.kind === "avg" && (req.rule.days === 7 || req.rule.days === 30) ? { kind: "avg", days: req.rule.days }
    : (() => { throw new DataError("rule must be spot, or avg with days 7 or 30", 400); })();
  const cur = typeof req.currency === "string" ? req.currency.trim().toLowerCase() : "usd";
  if (cur !== "usd" && !isCurrency(cur)) throw new DataError(`currency must be usd or one of the supported codes, got "${req.currency}"`, 400);
  const currency = cur === "usd" ? undefined : cur;
  if (!Array.isArray(req.lines) || req.lines.length === 0) throw new DataError("add at least one recipient", 400);
  if (req.lines.length > MAX_LINES) throw new DataError(`at most ${MAX_LINES} recipients per batch`, 400);
  const seen = new Set<string>();
  const lines = req.lines.map((l, i) => {
    const recipient = checkAddress(l.recipient, `recipient on line ${i + 1}`);
    if (recipient === payer) throw new DataError(`line ${i + 1} pays the payer's own wallet`, 400);
    if (seen.has(recipient)) throw new DataError(`line ${i + 1} repeats a recipient`, 400);
    seen.add(recipient);
    if (currency) {
      let minor: bigint;
      try { minor = toMinor(String(l.amount ?? l.usd)); } catch (e) { throw new DataError(`line ${i + 1}: ${(e as Error).message}`, 400); }
      if (minor <= 0n) throw new DataError(`line ${i + 1}: amount must be more than zero`, 400);
      return { recipient, amount: centsToUsd(minor) };
    }
    let cents: bigint;
    try { cents = usdToCents(String(l.usd ?? l.amount)); } catch (e) { throw new DataError(`line ${i + 1}: ${(e as Error).message}`, 400); }
    if (cents <= 0n || cents > MAX_LINE_USD) throw new DataError(`line ${i + 1}: amount must be between $0.01 and $1,000,000`, 400);
    return { recipient, usd: centsToUsd(cents) };
  });
  const exitLimitBps = req.exitLimitBps ?? 200;
  if (!Number.isInteger(exitLimitBps) || exitLimitBps < 10 || exitLimitBps > 5_000) throw new DataError("exit limit must be 0.1% to 50%", 400);
  let vesting: VestingChoice | null = null;
  if (req.vesting) {
    const v = req.vesting;
    vesting = { cliffDays: Number(v.cliffDays), durationDays: Number(v.durationDays), frequencyDays: Number(v.frequencyDays) };
    try { scheduleFor(0, vesting); } catch (e) { throw new DataError((e as Error).message, 400); }
  }
  return { payer, mint, rule, exitLimitBps, split: !!req.split, lines, vesting, ...(currency ? { currency } : {}) };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function quoteFor(token: TokenInfo, rateUsd: string, spotUsd: string, cents: bigint, ref?: PoolRef): Promise<Quote> {
  const units = tokenUnitsFor(cents, rateUsd, token.decimals);
  const q = await quoteSell(token.mint, units, USDC_MINT);
  await pause(250); // stay well under the free Jupiter limit
  const value = ref ? poolValueUsdcUnits(units, ref) : spotValueUsdcUnits(units, token.decimals, spotUsd);
  return {
    inUnits: units.toString(),
    outUsdcUnits: q.outAmount,
    exitCostBps: exitCostBps(value, BigInt(q.outAmount)),
    lossBps: lossBps(cents, BigInt(q.outAmount)),
    priceImpactPct: q.priceImpactPct,
    retrievedAt: new Date().toISOString(),
    source: "jupiter:/swap/v1/quote",
  };
}

/** A ~$10 sale that shows the price the pool itself pays: the baseline selling costs are measured against. */
async function poolRefFor(token: TokenInfo, spotUsd: string): Promise<PoolRef> {
  const units = tokenUnitsFor(1_000n, spotUsd, token.decimals);
  const q = await quoteSell(token.mint, units, USDC_MINT);
  await pause(250);
  return { inUnits: units.toString(), outUsdcUnits: q.outAmount, retrievedAt: new Date().toISOString() };
}

/** Turn lines promised in another currency into dollars at CoinGecko's USDC rate, rounded up per line. */
async function toDollars(req: BuildRequest): Promise<{ lines: { recipient: string; usd: string }[]; fiat?: Fiat }> {
  if (!req.currency) return { lines: req.lines.map((l) => ({ recipient: l.recipient, usd: l.usd! })) };
  const code = req.currency as CurrencyCode;
  const fx = await fxRate(code);
  const perUsd = perUsdFrom(fx.local, fx.usd);
  const amounts = req.lines.map((l) => l.amount!);
  const lines = req.lines.map((l, i) => {
    const cents = centsFor(l.amount!, perUsd);
    if (cents <= 0n || cents > MAX_LINE_USD) throw new DataError(`line ${i + 1}: amount must be worth between $0.01 and $1,000,000`, 400);
    return { recipient: l.recipient, usd: centsToUsd(cents) };
  });
  return { lines, fiat: { code, perUsd, source: fx.series, amounts } };
}

export async function buildSheet(raw: BuildRequest, now = Date.now()): Promise<BuildResult> {
  const valid = validate(raw);
  const { lines: dollarLines, fiat } = await toDollars(valid);
  const req = { ...valid, lines: dollarLines };
  const facts = await mintFacts(req.mint);
  if (facts.blockers.length) throw new DataError(`Aequum won't pay in this token: ${facts.blockers.join("; ")}`, 422);
  const coin = await lookupMint(req.mint);
  const token: TokenInfo = {
    mint: req.mint, symbol: coin.symbol, name: coin.name, decimals: facts.decimals,
    coingeckoId: coin.coingeckoId, program: facts.program, transferFee: facts.transferFee,
  };

  const spot = await spotPrice(req.mint, coin.coingeckoId);
  const nowSec = Math.floor(now / 1000);
  let window = { from: nowSec, to: nowSec };
  let series: Series = spot.series;
  if (req.rule.kind === "avg") {
    window = avgWindow(nowSec, req.rule.days);
    series = await priceHistory(req.mint, coin.coingeckoId, window.from, window.to);
  }
  const rateUsd = computeRate(req.rule, series, window, spot.usd);
  const spotUsd = toSigString(spot.usd);

  // Record what the other rules give today, so a payer who shops for the cheapest rule is visible.
  let alternatives: RateSheet["alternatives"];
  try {
    const w30 = avgWindow(nowSec, 30), w7 = avgWindow(nowSec, 7);
    const s30 = req.rule.kind === "avg" && req.rule.days === 30 ? series : await priceHistory(req.mint, coin.coingeckoId, w30.from, w30.to);
    alternatives = { spot: spotUsd, avg7: toSigString(meanInWindow(s30.points, w7.from, w7.to)), avg30: toSigString(meanInWindow(s30.points, w30.from, w30.to)) };
  } catch {
    alternatives = undefined; // best effort: never block a payout on the comparison
  }
  const exitLimitBps = req.exitLimitBps!;

  // Measure selling costs against the pool's own price, then size the batch's token leg: recipients who sell
  // on the same day sell into the same pool, so the limit applies to the whole batch, not each line alone.
  const ref = await poolRefFor(token, spotUsd);
  const lineCents = req.lines.map((l) => usdToCents(l.usd));
  const sized = await sizeLeg(lineCents, exitLimitBps, !!req.split, (c) => quoteFor(token, rateUsd, spotUsd, c, ref));
  const ladderOut: BuildResult["ladder"] = sized.ladder.map((p) => ({ usd: centsToUsd(p.cents), exitCostPct: (p.lossBps / 100).toFixed(2) }));
  const lines0: Line[] = buildLines(req.lines.map((l, i) => ({ recipient: l.recipient, usd: l.usd, tokenUsd: centsToUsd(sized.parts[i]) })), rateUsd, token);
  const batchQuote: Quote | null = sized.parts.some((c) => c > 0n) ? sized.leg : null;
  const lines: Line[] = [...lines0];

  // Each line's own quote: what that recipient alone would get selling their payout.
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    lines[i] = { ...l, quote: BigInt(l.tokenCents) === 0n ? null : await quoteFor(token, rateUsd, spotUsd, BigInt(l.tokenCents), ref) };
  }

  const sheet: RateSheet = {
    v: SHEET_VERSION,
    app: "aequum",
    createdAt: new Date(now).toISOString(),
    payer: req.payer,
    token,
    rule: req.rule,
    window,
    series,
    spot: { usd: spotUsd, source: spot.series },
    rateUsd,
    spotGapBps: gapBps(spotUsd, rateUsd),
    exitLimitBps,
    lines,
    totals: totals(lines),
    attribution: "Data by CoinGecko API",
  };
  sheet.poolRef = ref;
  sheet.poolGapBps = poolGapBps(BigInt(ref.inUnits), token.decimals, spotUsd, ref);
  if (batchQuote && lines.length > 1) sheet.batchExit = batchQuote;
  if (alternatives) sheet.alternatives = alternatives;
  if (fiat) sheet.fiat = fiat;
  if (req.vesting) {
    if (token.program !== "spl-token") throw new DataError("Vesting works with standard SPL tokens only, not Token-2022 tokens", 422);
    const v = scheduleFor(nowSec, req.vesting);
    for (const [i, l] of lines.entries()) {
      if (BigInt(l.tokenUnits) === 0n) continue;
      try { amounts(BigInt(l.tokenUnits), v); } catch (e) { throw new DataError(`Line ${i + 1}: ${(e as Error).message}`, 400); }
    }
    sheet.vesting = v;
  }
  return { sheet, hash: sheetHash(sheet), warnings: warnings(sheet), ladder: ladderOut };
}
