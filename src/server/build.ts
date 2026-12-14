// Build a rate sheet: price the token from CoinGecko, quote the exit on Jupiter, size each payout.
import { PublicKey } from "@solana/web3.js";
import { centsToUsd, tokenUnitsFor, toSigString, usdToCents } from "../core/decimal.js";
import {
  avgWindow, buildLines, meanInWindow, computeRate, exitCostBps, gapBps, lossBps, spotValueUsdcUnits, SHEET_VERSION, sheetHash, totals, USDC_MINT, warnings,
  type Line, type LineInput, type Quote, type RateSheet, type Rule, type Series, type TokenInfo, type Warning,
} from "../core/sheet.js";
import { amounts, scheduleFor, type VestingChoice } from "../core/vesting.js";
import { allocate, ladderSizes, maxSafeCents, type LadderPoint } from "../core/split.js";
import { lookupMint, priceHistory, spotPrice, DataError } from "./coingecko.js";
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
  lines: { recipient: string; usd: string }[];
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
  if (!Array.isArray(req.lines) || req.lines.length === 0) throw new DataError("add at least one recipient", 400);
  if (req.lines.length > MAX_LINES) throw new DataError(`at most ${MAX_LINES} recipients per batch`, 400);
  const seen = new Set<string>();
  const lines = req.lines.map((l, i) => {
    const recipient = checkAddress(l.recipient, `recipient on line ${i + 1}`);
    if (recipient === payer) throw new DataError(`line ${i + 1} pays the payer's own wallet`, 400);
    if (seen.has(recipient)) throw new DataError(`line ${i + 1} repeats a recipient`, 400);
    seen.add(recipient);
    let cents: bigint;
    try { cents = usdToCents(String(l.usd)); } catch (e) { throw new DataError(`line ${i + 1}: ${(e as Error).message}`, 400); }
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
  return { payer, mint, rule, exitLimitBps, split: !!req.split, lines, vesting };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function quoteFor(token: TokenInfo, rateUsd: string, spotUsd: string, cents: bigint): Promise<Quote> {
  const units = tokenUnitsFor(cents, rateUsd, token.decimals);
  const q = await quoteSell(token.mint, units, USDC_MINT);
  await pause(250); // stay well under the free Jupiter limit
  return {
    inUnits: units.toString(),
    outUsdcUnits: q.outAmount,
    exitCostBps: exitCostBps(spotValueUsdcUnits(units, token.decimals, spotUsd), BigInt(q.outAmount)),
    lossBps: lossBps(cents, BigInt(q.outAmount)),
    priceImpactPct: q.priceImpactPct,
    retrievedAt: new Date().toISOString(),
    source: "jupiter:/swap/v1/quote",
  };
}

export async function buildSheet(raw: BuildRequest, now = Date.now()): Promise<BuildResult> {
  const req = validate(raw);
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

  // Measure the exit at a few sizes of the whole batch: recipients who sell on the same day sell into the
  // same pool, so the limit applies to the batch's token leg, not to each line alone.
  const lineCents = req.lines.map((l) => usdToCents(l.usd));
  const batchCents = lineCents.reduce((a, c) => a + c, 0n);
  const ladder: LadderPoint[] = [];
  const ladderOut: BuildResult["ladder"] = [];
  for (const c of ladderSizes(batchCents)) {
    const q = await quoteFor(token, rateUsd, spotUsd, c);
    ladder.push({ cents: c, lossBps: q.exitCostBps });
    ladderOut.push({ usd: centsToUsd(c), exitCostPct: (q.exitCostBps / 100).toFixed(2) });
  }
  let safe = maxSafeCents(ladder, exitLimitBps);
  let parts = req.split ? allocate(lineCents, safe) : lineCents;
  const inputs = (): LineInput[] => req.lines.map((l, i) => ({ recipient: l.recipient, usd: l.usd, tokenUsd: centsToUsd(parts[i]) }));
  let lines: Line[] = buildLines(inputs(), rateUsd, token);

  // Confirm the batch's whole token leg with one quote; if it still exceeds the limit, shrink it once.
  const legCents = () => lines.reduce((a, l) => a + BigInt(l.tokenCents), 0n);
  let batchQuote: Quote | null = legCents() > 0n ? await quoteFor(token, rateUsd, spotUsd, legCents()) : null;
  // The loss curve between quoted sizes isn't straight, so correct up to three times, each time scaling the
  // leg by how far over the limit it was (never by less than 10%).
  for (let tries = 0; req.split && batchQuote && batchQuote.exitCostBps > exitLimitBps && tries < 3; tries++) {
    const scale = Math.max(0.5, Math.min(0.9, exitLimitBps / batchQuote.exitCostBps));
    safe = (legCents() * BigInt(Math.floor(scale * 1000))) / 1000n;
    parts = allocate(lineCents, safe);
    lines = buildLines(inputs(), rateUsd, token);
    batchQuote = legCents() > 0n ? await quoteFor(token, rateUsd, spotUsd, legCents()) : null;
  }

  // Each line's own quote: what that recipient alone would get selling their payout.
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    lines[i] = { ...l, quote: BigInt(l.tokenCents) === 0n ? null : await quoteFor(token, rateUsd, spotUsd, BigInt(l.tokenCents)) };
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
  if (batchQuote && lines.length > 1) sheet.batchExit = batchQuote;
  if (alternatives) sheet.alternatives = alternatives;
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
