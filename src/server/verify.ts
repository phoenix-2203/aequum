// Check a payout transaction against its rate sheet. Used by the receipt page and `npm run verify`.
import { buildLines, computeRate, exitCostBps, gapBps, lossBps, parseMemo, spotValueUsdcUnits, sheetHash, totals, USDC_MINT, type RateSheet } from "../core/sheet.js";
import { priceHistory } from "./coingecko.js";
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
}

type TokenBal = { accountIndex: number; mint: string; owner?: string; uiTokenAmount: { amount: string } };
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
  const t = totals(sheet.lines);
  out.push({ name: "Totals add up", ok: JSON.stringify(t) === JSON.stringify(sheet.totals), detail: `$${(Number(t.usdCents) / 100).toFixed(2)}` });
  const quotesOk = sheet.lines.every((l) => !l.quote || (
    l.quote.lossBps === lossBps(BigInt(l.tokenCents), BigInt(l.quote.outUsdcUnits)) &&
    l.quote.exitCostBps === exitCostBps(spotValueUsdcUnits(BigInt(l.quote.inUnits), sheet.token.decimals, sheet.spot.usd), BigInt(l.quote.outUsdcUnits))));
  out.push({ name: "Exit losses recompute from the recorded quotes", ok: quotesOk, detail: "Jupiter quotes kept in the sheet" });
  if (sheet.batchExit) {
    const b = sheet.batchExit;
    const leg = sheet.lines.reduce((a, l) => a + BigInt(l.tokenUnits), 0n);
    const ok = BigInt(b.inUnits) >= leg && b.exitCostBps === exitCostBps(spotValueUsdcUnits(BigInt(b.inUnits), sheet.token.decimals, sheet.spot.usd), BigInt(b.outUsdcUnits));
    out.push({ name: "Whole batch's token part was quoted as one sale", ok, detail: `${(b.exitCostBps / 100).toFixed(2)}% if every recipient sells the same day (limit ${(sheet.exitLimitBps / 100).toFixed(2)}%)` });
  }
  return out;
}

/** Re-fetch the price history from CoinGecko now and compare. Spot can't be re-fetched exactly, so it is reported, not judged. */
export async function checkAgainstCoinGecko(sheet: RateSheet): Promise<Check> {
  const name = "CoinGecko still gives the same rate";
  if (sheet.rule.kind === "spot")
    return { name, ok: null, detail: "Spot prices can't be re-fetched for a past moment; the recorded spot response is in the sheet." };
  try {
    const fresh = await priceHistory(sheet.token.mint, sheet.token.coingeckoId, sheet.window.from, sheet.window.to);
    const rate = computeRate(sheet.rule, fresh, sheet.window, Number(sheet.spot.usd));
    const diff = Math.abs(gapBps(rate, sheet.rateUsd));
    return { name, ok: diff <= REFETCH_TOLERANCE_BPS, detail: `re-fetched ${rate} (${(diff / 100).toFixed(2)}% from the sheet)` };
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
  if (refetch) r.checks.push(await checkAgainstCoinGecko(sheet));
  r.ok = r.checks.every((c) => c.ok !== false);
  return r;
}
