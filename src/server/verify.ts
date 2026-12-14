// Check a payout transaction against its rate sheet. Used by the receipt page and `npm run verify`.
import { avgWindow, buildLines, computeRate, exitCostBps, exitValueUsdcUnits, gapBps, lossBps, parseMemo, poolGapBps, spotValueUsdcUnits, sheetHash, totals, USDC_MINT, type RateSheet } from "../core/sheet.js";
import { fxHistory, historyByMint, priceHistory } from "./coingecko.js";
import { centsFor, perUsdFrom } from "../core/fiat.js";
import { rpc } from "./chain.js";
import bs58 from "bs58";
import { ACCOUNT_INDEX, amounts, decodeParams, describe, LOCK_PROGRAM } from "../core/vesting.js";

export interface Check { name: string; ok: boolean | null; detail: string }
export interface Receipt {
  signature: string;
  hash: string | null;
  first: number | null;
  last: number | null;
  blockTime: number | null;
  slot: number | null;
  checks: Check[];
  ok: boolean;
  sheet: RateSheet | null;
  /** Lines (1-based) whose tokens and USDC arrived in full in this transaction. */
  paidLines?: number[];
}

type TokenBal = { accountIndex: number; mint: string; owner?: string; uiTokenAmount: { amount: string; decimals?: number } };
type ParsedIx = { program?: string; programId: string; parsed?: unknown; accounts?: string[]; data?: string };
interface Tx {
  slot: number;
  blockTime: number | null;
  meta: { err: unknown; preTokenBalances: TokenBal[]; postTokenBalances: TokenBal[]; logMessages?: string[] } | null;
  transaction: { message: { accountKeys: { pubkey: string; signer: boolean }[]; instructions: ParsedIx[] } };
}

const MEMO_PROGRAMS = new Set(["MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo"]);
/** Re-fetched averages may differ slightly if CoinGecko revises a point; within this we call it a match. */
export const REFETCH_TOLERANCE_BPS = 50;

export function memoOf(tx: Tx): string | null {
  for (const ix of tx.transaction.message.instructions) {
    if (MEMO_PROGRAMS.has(ix.programId) && typeof ix.parsed === "string") return ix.parsed;
  }
  const log = tx.meta?.logMessages?.find((l) => l.includes("aequum:v1:"));
  return log ?? null;
}

/** Net change in raw units of `mint` held by `owner` across the transaction. */
export function deltaFor(tx: Tx, owner: string, mint: string): bigint {
  const sum = (bals: TokenBal[]) =>
    bals.filter((b) => b.owner === owner && b.mint === mint).reduce((a, b) => a + BigInt(b.uiTokenAmount.amount), 0n);
  return sum(tx.meta?.postTokenBalances ?? []) - sum(tx.meta?.preTokenBalances ?? []);
}

/**
 * For a vesting sheet: find the Jupiter Lock escrow this transaction made for line `l` and say whether it
 * locks exactly the sheet's amount, for the right recipient and token, on the sheet's schedule, with nobody
 * able to cancel it or redirect it. Returns the units that reached the escrow when everything matches.
 */
export function vestedFor(tx: Tx, sheet: RateSheet, line: RateSheet["lines"][number]): { units: bigint; detail: string } {
  const v = sheet.vesting!;
  const want = amounts(BigInt(line.tokenUnits), v);
  for (const ix of tx.transaction.message.instructions) {
    if (ix.programId !== LOCK_PROGRAM.toBase58() || !ix.accounts || !ix.data) continue;
    const a = ix.accounts;
    if (a[ACCOUNT_INDEX.recipient] !== line.recipient) continue;
    const p = decodeParams(bs58.decode(ix.data));
    if (!p) return { units: 0n, detail: "unreadable Jupiter Lock instruction" };
    const problems: string[] = [];
    if (a[ACCOUNT_INDEX.mint] !== sheet.token.mint) problems.push("wrong token");
    if (a[ACCOUNT_INDEX.sender] !== sheet.payer) problems.push("not funded by the payer");
    if (p.start !== BigInt(v.start) || p.cliff !== BigInt(v.cliff) || p.frequency !== BigInt(v.frequency) || p.periods !== BigInt(v.periods)) problems.push("schedule differs from the sheet");
    if (p.cliffUnlock !== want.cliffUnlock || p.perPeriod !== want.perPeriod) problems.push("amounts differ from the sheet");
    if (p.cancelMode !== 0 || p.updateRecipientMode !== 0) problems.push("lock can be cancelled or redirected");
    if (problems.length) return { units: 0n, detail: problems.join("; ") };
    const units = deltaFor(tx, a[ACCOUNT_INDEX.escrow], sheet.token.mint);
    return { units, detail: `locked in Jupiter Lock escrow ${a[ACCOUNT_INDEX.escrow].slice(0, 8)}…, ${describe(v)}` };
  }
  return { units: 0n, detail: "no Jupiter Lock escrow for this recipient" };
}

/** Around a spot price's time, how far CoinGecko's own prices may sit from it before the spot is called wrong. */
export const SPOT_BAND_SEC = 900;
export const SPOT_SLACK_BPS = 200;
export const FX_BAND_SEC = 3 * 3600;

/**
 * Is a recorded spot price plausible? It must sit inside the range of CoinGecko's prices for the mint within
 * 15 minutes of its time, widened by 2%. A spot made up by the payer falls outside; normal movement doesn't.
 */
export function spotMatchesHistory(spotUsd: number, at: number, points: [number, number][], slackBps = SPOT_SLACK_BPS, bandSec = SPOT_BAND_SEC): { ok: boolean | null; detail: string } {
  const near = points.filter(([t]) => Math.abs(t - at) <= bandSec).map(([, p]) => p);
  // CoinGecko keeps 5-minute prices only for recent days and hourly ones after that. With fewer than three
  // prices around the spot there is no fair range to judge it by, so say so instead of failing an honest receipt.
  if (near.length < 3) return { ok: null, detail: near.length ? `only ${near.length} CoinGecko price${near.length > 1 ? "s" : ""} within 15 minutes (older data is hourly): too coarse to judge` : "CoinGecko has no prices within 15 minutes of the recorded spot" };
  const lo = Math.min(...near) * (1 - slackBps / 10_000), hi = Math.max(...near) * (1 + slackBps / 10_000);
  const ok = spotUsd >= lo && spotUsd <= hi;
  return { ok, detail: `recorded spot ${spotUsd} ${ok ? "is inside" : "is outside"} CoinGecko's prices within 15 minutes (${Math.min(...near)} – ${Math.max(...near)}, ±${slackBps / 100}%)` };
}

/** The token's decimals as the chain reports them in this transaction, if it moved the token. */
export function decimalsCheck(tx: Tx, sheet: RateSheet): Check | null {
  const seen = [...(tx.meta?.preTokenBalances ?? []), ...(tx.meta?.postTokenBalances ?? [])]
    .find((b) => b.mint === sheet.token.mint && typeof b.uiTokenAmount.decimals === "number");
  if (!seen) return null;
  const d = seen.uiTokenAmount.decimals!;
  return { name: "Token decimals match the mint on chain", ok: d === sheet.token.decimals, detail: `${sheet.token.symbol}: ${d} on chain, ${sheet.token.decimals} in the sheet` };
}

/** Every check that needs only the sheet itself. */
export function checkSheet(sheet: RateSheet, hash: string): Check[] {
  const out: Check[] = [];
  const h = sheetHash(sheet);
  out.push({ name: "Sheet matches the hash on chain", ok: h === hash, detail: h === hash ? `sha256 ${h.slice(0, 16)}…` : `sheet hashes to ${h}` });

  let rate = "";
  try {
    rate = computeRate(sheet.rule, sheet.series, sheet.window, Number(sheet.spot.usd));
    out.push({ name: "Rate recomputes from the recorded prices", ok: rate === sheet.rateUsd, detail: `${rate} USD per ${sheet.token.symbol}` });
  } catch (e) {
    out.push({ name: "Rate recomputes from the recorded prices", ok: false, detail: (e as Error).message });
  }
  // The window must be the one the rule gives for the moment the sheet was made, so a payer can't pick a
  // lucky stretch of history (which would still re-fetch cleanly from CoinGecko).
  const made = Math.floor(Date.parse(sheet.createdAt) / 1000);
  const want = sheet.rule.kind === "avg" ? avgWindow(made, sheet.rule.days) : { from: made, to: made };
  const windowOk = sheet.window.from === want.from && sheet.window.to === want.to && (sheet.rule.kind === "spot" || sheet.rule.days === 7 || sheet.rule.days === 30);
  out.push({ name: "Price window is the rule's window for the pricing date", ok: windowOk, detail: windowOk
    ? (sheet.rule.kind === "spot" ? `spot at ${sheet.createdAt}` : `the ${sheet.rule.days} UTC days closed before ${sheet.createdAt.slice(0, 10)}`)
    : `sheet uses ${sheet.window.from}–${sheet.window.to}; the rule gives ${want.from}–${want.to}` });
  out.push({ name: "Spot gap recomputes", ok: gapBps(sheet.spot.usd, sheet.rateUsd) === sheet.spotGapBps, detail: `${(sheet.spotGapBps / 100).toFixed(2)}%` });

  const rebuilt = buildLines(
    sheet.lines.map((l) => ({ recipient: l.recipient, usd: (Number(l.usdCents) / 100).toFixed(2), tokenUsd: (Number(l.tokenCents) / 100).toFixed(2) })),
    sheet.rateUsd, sheet.token,
  );
  const same = rebuilt.every((r, i) => {
    const l = sheet.lines[i];
    return r.tokenUnits === l.tokenUnits && r.sendUnits === l.sendUnits && r.usdcUnits === l.usdcUnits && r.usdcCents === l.usdcCents;
  });
  out.push({ name: "Every amount recomputes from the rate (rounded up)", ok: same, detail: `${sheet.lines.length} lines` });
  if (sheet.fiat) {
    const f = sheet.fiat, code = f.code.toUpperCase();
    let ok = false, detail = "";
    try {
      const per = perUsdFrom(f.source.local, f.source.usd);
      const linesOk = f.amounts.length === sheet.lines.length && sheet.lines.every((l, i) => centsFor(f.amounts[i], per).toString() === l.usdCents);
      ok = per === f.perUsd && linesOk;
      detail = per !== f.perUsd ? `rate recomputes to ${per} ${code} per USD, sheet says ${f.perUsd}`
        : linesOk ? `${f.perUsd} ${code} per USD, from USDC's CoinGecko price in ${code}; each line rounded up to the cent`
        : "a line's dollar amount doesn't match its promise at the recorded rate";
    } catch (e) { detail = (e as Error).message; }
    out.push({ name: `Dollar amounts recompute from the ${code} promises`, ok, detail });
  }
  const recipients = new Set(sheet.lines.map((l) => l.recipient));
  out.push({ name: "Every line pays a different recipient", ok: recipients.size === sheet.lines.length, detail: recipients.size === sheet.lines.length ? `${recipients.size} recipients` : `${sheet.lines.length - recipients.size} repeated: one transfer could count for two lines` });
  const t = totals(sheet.lines);
  out.push({ name: "Totals add up", ok: JSON.stringify(t) === JSON.stringify(sheet.totals), detail: `$${(Number(t.usdCents) / 100).toFixed(2)}` });
  const quotesOk = sheet.lines.every((l) => !l.quote || (
    l.quote.lossBps === lossBps(BigInt(l.tokenCents), BigInt(l.quote.outUsdcUnits)) &&
    l.quote.exitCostBps === exitCostBps(exitValueUsdcUnits(BigInt(l.quote.inUnits), sheet), BigInt(l.quote.outUsdcUnits))));
  out.push({ name: "Exit losses recompute from the recorded quotes", ok: quotesOk, detail: sheet.poolRef ? "Jupiter quotes kept in the sheet, measured against the pool's own price from a ~$10 reference sale" : "Jupiter quotes kept in the sheet, measured against CoinGecko spot" });
  if (sheet.poolRef && sheet.poolGapBps !== undefined) {
    const g = poolGapBps(BigInt(sheet.poolRef.inUnits), sheet.token.decimals, sheet.spot.usd, sheet.poolRef);
    out.push({ name: "CoinGecko-vs-pool gap recomputes", ok: g === sheet.poolGapBps, detail: `CoinGecko spot is ${(Math.abs(g) / 100).toFixed(2)}% ${g >= 0 ? "above" : "below"} the pool's price` });
  }
  if (sheet.batchExit) {
    const b = sheet.batchExit;
    const leg = sheet.lines.reduce((a, l) => a + BigInt(l.tokenUnits), 0n);
    // The leg is quoted on its total in cents, rounded up once; the lines each round up, so they may sum to a few
    // smallest units more (at most one per line).
    const ok = BigInt(b.inUnits) + BigInt(sheet.lines.length) >= leg && b.exitCostBps === exitCostBps(exitValueUsdcUnits(BigInt(b.inUnits), sheet), BigInt(b.outUsdcUnits));
    out.push({ name: "Whole batch's token part was quoted as one sale", ok, detail: `${(b.exitCostBps / 100).toFixed(2)}% if every recipient sells the same day (limit ${(sheet.exitLimitBps / 100).toFixed(2)}%)` });
  }
  return out;
}

/**
 * Re-fetch prices from CoinGecko now, looked up by the mint's address, and compare. Averages must match within
 * REFETCH_TOLERANCE_BPS; a spot price must sit inside CoinGecko's prices around its time.
 */
export async function checkAgainstCoinGecko(sheet: RateSheet): Promise<Check> {
  const name = "CoinGecko still gives the same rate";
  try {
    if (sheet.rule.kind === "spot") {
      if (!sheet.token.coingeckoId)
        return { name, ok: null, detail: "Spot prices of unlisted tokens can't be re-fetched for a past moment; the recorded response is in the sheet." };
      const at = sheet.spot.source.points[0]?.[0] ?? Math.floor(Date.parse(sheet.createdAt) / 1000);
      const h = await historyByMint(sheet.token.mint, at - SPOT_BAND_SEC, at + SPOT_BAND_SEC);
      return { name, ...spotMatchesHistory(Number(sheet.spot.usd), at, h.points) };
    }
    const fresh = sheet.token.coingeckoId
      ? await historyByMint(sheet.token.mint, sheet.window.from, sheet.window.to)
      : await priceHistory(sheet.token.mint, null, sheet.window.from, sheet.window.to);
    const rate = computeRate(sheet.rule, fresh, sheet.window, Number(sheet.spot.usd));
    const diff = Math.abs(gapBps(rate, sheet.rateUsd));
    return { name, ok: diff <= REFETCH_TOLERANCE_BPS, detail: `re-fetched ${rate} for this mint (${(diff / 100).toFixed(2)}% from the sheet)` };
  } catch (e) {
    return { name, ok: null, detail: `could not re-fetch: ${(e as Error).message}` };
  }
}

/** The recorded exchange rate must sit inside CoinGecko's USDC prices in that currency around its time. */
export async function checkFxAgainstCoinGecko(sheet: RateSheet): Promise<Check | null> {
  if (!sheet.fiat) return null;
  const f = sheet.fiat, name = `CoinGecko still gives the same ${f.code.toUpperCase()} rate`;
  try {
    const at = f.source.points[0]?.[0] ?? Math.floor(Date.parse(sheet.createdAt) / 1000);
    // Exchange rates move slowly, so a wider band than for token prices: enough to hold three hourly prices.
    const h = await fxHistory(f.code, at - FX_BAND_SEC, at + FX_BAND_SEC);
    const r = spotMatchesHistory(f.source.local, at, h.points, SPOT_SLACK_BPS, FX_BAND_SEC);
    return { name, ok: r.ok, detail: r.detail.replace("recorded spot", `recorded USDC price ${f.source.local} ${f.code.toUpperCase()}`).replace(/ \d+(\.\d+)? is (inside|outside)/, " is $2").replace(/within 15 minutes/g, "within 3 hours") };
  } catch (e) {
    return { name, ok: null, detail: `could not re-fetch: ${(e as Error).message}` };
  }
}

export async function verifyPayout(signature: string, loadSheet: (hash: string) => Promise<RateSheet | null>, refetch = true): Promise<Receipt> {
  const r: Receipt = { signature, hash: null, first: null, last: null, blockTime: null, slot: null, checks: [], ok: false, sheet: null };
  const tx = await rpc<Tx | null>("getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
  if (!tx) {
    r.checks.push({ name: "Transaction found", ok: false, detail: "not found on mainnet (wrong signature, or not confirmed yet)" });
    return r;
  }
  r.blockTime = tx.blockTime;
  r.slot = tx.slot;
  r.checks.push({ name: "Transaction succeeded", ok: tx.meta?.err == null, detail: tx.meta?.err ? JSON.stringify(tx.meta.err) : `slot ${tx.slot}` });

  const memo = memoOf(tx);
  const m = memo ? parseMemo(memo) : null;
  if (!m) {
    r.checks.push({ name: "Aequum memo present", ok: false, detail: "no aequum:v1 memo in this transaction" });
    return r;
  }
  Object.assign(r, { hash: m.hash, first: m.first, last: m.last });
  const sheet = await loadSheet(m.hash);
  if (!sheet) {
    r.checks.push({ name: "Rate sheet available", ok: false, detail: `no sheet stored for ${m.hash}` });
    return r;
  }
  r.sheet = sheet;
  r.checks.push(...checkSheet(sheet, m.hash));

  const signers = tx.transaction.message.accountKeys.filter((k) => k.signer).map((k) => k.pubkey);
  const dec = decimalsCheck(tx, sheet);
  if (dec) r.checks.push(dec);
  r.checks.push({ name: "Signed by the payer on the sheet", ok: signers.includes(sheet.payer), detail: sheet.payer });

  if (m.last > sheet.lines.length) {
    r.checks.push({ name: "Memo line range fits the sheet", ok: false, detail: `lines ${m.first}-${m.last} of ${sheet.lines.length}` });
  } else {
    for (let i = m.first - 1; i < m.last; i++) {
      const l = sheet.lines[i];
      const vest = sheet.vesting && BigInt(l.tokenUnits) > 0n ? vestedFor(tx, sheet, l) : null;
      const got = vest ? vest.units : deltaFor(tx, l.recipient, sheet.token.mint);
      const gotUsdc = deltaFor(tx, l.recipient, USDC_MINT);
      const ok = got >= BigInt(l.tokenUnits) && gotUsdc >= BigInt(l.usdcUnits);
      if (ok && tx.meta?.err == null) (r.paidLines ??= []).push(i + 1);
      r.checks.push({
        name: vest ? `Line ${i + 1} locked for the recipient in full` : `Line ${i + 1} received in full`,
        ok,
        detail: `${got} of ${l.tokenUnits} ${sheet.token.symbol} units${BigInt(l.usdcUnits) > 0n ? `, ${gotUsdc} of ${l.usdcUnits} USDC units` : ""}${vest ? ` · ${vest.detail}` : ""}`,
      });
    }
  }
  if (tx.blockTime) {
    const age = tx.blockTime - Math.floor(Date.parse(sheet.createdAt) / 1000);
    r.checks.push({ name: "Paid soon after pricing", ok: age >= -60 && age <= 600, detail: `${age}s after the sheet was made` });
  }
  if (refetch) {
    r.checks.push(await checkAgainstCoinGecko(sheet));
    const fx = await checkFxAgainstCoinGecko(sheet);
    if (fx) r.checks.push(fx);
  }
  r.ok = r.checks.every((c) => c.ok !== false);
  return r;
}

/** Which lines of a sheet are paid on chain, by which transactions. */
export interface PaidState {
  hash: string;
  lines: number;
  paid: { line: number; signatures: string[] }[];
  unpaid: number[];
  /** Lines paid by more than one transaction. */
  twice: number[];
  /** False if the payer's history couldn't be read back to the sheet's creation, so unpaid lines may be paid. */
  complete: boolean;
}

export interface SigInfo { signature: string; memo: string | null; err: unknown; blockTime?: number | null }

/** Signatures of the payer's recent transactions whose memo names this sheet. */
export function matching(sigs: SigInfo[], hash: string): string[] {
  return sigs.filter((x) => x.err == null && x.memo?.includes(`aequum:v1:${hash}:`)).map((x) => x.signature);
}

/** Put per-transaction results together: every line, who paid it, what's left. */
export function tally(lines: number, results: { signature: string; paidLines?: number[] }[], complete: boolean, hash: string): PaidState {
  const by = new Map<number, string[]>();
  for (const r of results) for (const n of r.paidLines ?? []) by.set(n, [...(by.get(n) ?? []), r.signature]);
  const all = Array.from({ length: lines }, (_, i) => i + 1);
  return {
    hash, lines, complete,
    paid: all.filter((n) => by.has(n)).map((n) => ({ line: n, signatures: by.get(n)! })),
    unpaid: all.filter((n) => !by.has(n)),
    twice: all.filter((n) => (by.get(n)?.length ?? 0) > 1),
  };
}

/**
 * Read the payer's recent history and find every transaction that pays this sheet, checking each one's transfers
 * (no CoinGecko calls). This is what makes finishing a failed batch safe: a line counts as paid only if its
 * tokens and USDC arrived in full in a successful transaction carrying this sheet's memo.
 */
export async function paidState(
  hash: string,
  loadSheet: (hash: string) => Promise<RateSheet | null>,
  deps: { signatures: (payer: string) => Promise<SigInfo[]>; verify: typeof verifyPayout } = {
    signatures: (payer) => rpc<SigInfo[]>("getSignaturesForAddress", [payer, { limit: 1000, commitment: "confirmed" }]),
    verify: verifyPayout,
  },
): Promise<PaidState | null> {
  const sheet = await loadSheet(hash);
  if (!sheet) return null;
  const sigs = await deps.signatures(sheet.payer);
  const made = Math.floor(Date.parse(sheet.createdAt) / 1000);
  const oldest = sigs.at(-1)?.blockTime;
  // Complete if the page wasn't full (that's all the history) or it reaches back past the sheet's creation.
  const complete = sigs.length < 1000 || (oldest != null && oldest < made - 60);
  const results = [];
  for (const sig of matching(sigs, hash)) results.push(await deps.verify(sig, async (h) => (h === hash ? sheet : null), false));
  return tally(sheet.lines.length, results, complete, hash);
}
