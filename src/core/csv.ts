import { centsToUsd, unitsToUi } from "./decimal.js";
import { USDC_DECIMALS, ruleLabel, type RateSheet } from "./sheet.js";

/** Which transaction paid which lines. Lines are numbered from 1, as in the memo. */
export interface PaidTx { first: number; last: number; signature: string; blockTime?: number | null }

export type Side = "payer" | "recipient";

const cell = (v: string | number): string => {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const row = (cells: (string | number)[]) => cells.map(cell).join(",");

const isoUtc = (sec: number) => new Date(sec * 1000).toISOString().replace(".000Z", "Z");
/** Awaken asks for MM/DD/YYYY HH:MM:SS in UTC. */
export function awakenDate(sec: number): string {
  const d = new Date(sec * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function txFor(line: number, txs: PaidTx[]): PaidTx | undefined {
  return txs.find((t) => line >= t.first && line <= t.last);
}

/**
 * Plain CSV for accountants and payroll tools: one row per payout line, every amount exact.
 * Lines that were not in any of `txs` are left out, so the file only lists what was actually sent.
 */
export function plainCsv(sheet: RateSheet, hash: string, txs: PaidTx[], origin = "https://aequum.duckdns.org", labels: Record<string, string> = {}): string {
  const withLabels = Object.keys(labels).length > 0;
  const sym = sheet.token.symbol;
  const head = ["date_utc", "recipient", "promised_usd", "token", "token_mint", "rule", "rate_usd",
    `${sym}_amount`, `${sym}_value_usd`, "usdc_amount", "usdc_value_usd", "exit_cost_pct",
    "transaction", "sheet_hash", "receipt",
    ...(sheet.fiat ? [`promised_${sheet.fiat.code}`, `${sheet.fiat.code}_per_usd`] : []), ...(withLabels ? ["label"] : [])];
  const out = [row(head)];
  sheet.lines.forEach((l, i) => {
    const tx = txFor(i + 1, txs);
    if (!tx) return;
    const when = tx.blockTime ?? Math.floor(Date.parse(sheet.createdAt) / 1000);
    out.push(row([
      isoUtc(when), l.recipient, centsToUsd(BigInt(l.usdCents)), sym, sheet.token.mint, ruleLabel(sheet.rule), sheet.rateUsd,
      unitsToUi(BigInt(l.tokenUnits), sheet.token.decimals), centsToUsd(BigInt(l.tokenCents)),
      unitsToUi(BigInt(l.usdcUnits), USDC_DECIMALS), centsToUsd(BigInt(l.usdcCents)),
      l.quote ? (l.quote.exitCostBps / 100).toFixed(2) : "",
      tx.signature, hash, `${origin}/r/${tx.signature}`,
      ...(sheet.fiat ? [sheet.fiat.amounts[i], sheet.fiat.perUsd] : []), ...(withLabels ? [labels[l.recipient] ?? ""] : []),
    ]));
  });
  return out.join("\n") + "\n";
}

/**
 * Awaken Tax's CSV layout, one asset per row. The payer's file records what left the wallet
 * (the gross amount, so a Token-2022 transfer fee is included); a recipient's file records
 * what arrived. Each row carries the dollar value Aequum fixed for it, which a wallet sync
 * cannot recover on its own.
 */
export function awakenCsv(sheet: RateSheet, hash: string, txs: PaidTx[], side: Side, only?: string): string {
  const head = ["Date", "Received Quantity", "Received Currency", "Received Fiat Amount", "Sent Quantity", "Sent Currency",
    "Sent Fiat Amount", "Fee Amount", "Fee Currency", "Transaction Hash", "Notes", "Tag"];
  const out = [row(head)];
  const sym = sheet.token.symbol;
  sheet.lines.forEach((l, i) => {
    if (only && l.recipient !== only) return;
    const tx = txFor(i + 1, txs);
    if (!tx) return;
    const when = awakenDate(tx.blockTime ?? Math.floor(Date.parse(sheet.createdAt) / 1000));
    const note = `Aequum payout line ${i + 1}, promised ${sheet.fiat ? `${sheet.fiat.amounts[i]} ${sheet.fiat.code.toUpperCase()} = ` : ""}$${centsToUsd(BigInt(l.usdCents))}, rate $${sheet.rateUsd} (${ruleLabel(sheet.rule)}), sheet ${hash.slice(0, 16)}`;
    const parts: [string, string, string][] = [];
    if (BigInt(l.tokenUnits) > 0n) {
      const units = side === "payer" ? l.sendUnits : l.tokenUnits;
      parts.push([unitsToUi(BigInt(units), sheet.token.decimals), sym, centsToUsd(BigInt(l.tokenCents))]);
    }
    if (BigInt(l.usdcUnits) > 0n) parts.push([unitsToUi(BigInt(l.usdcUnits), USDC_DECIMALS), "USDC", centsToUsd(BigInt(l.usdcCents))]);
    for (const [qty, cur, fiat] of parts) {
      out.push(row(side === "payer"
        ? [when, "", "", "", qty, cur, fiat, "", "", tx.signature, note, ""]
        : [when, qty, cur, fiat, "", "", "", "", "", tx.signature, note, ""]));
    }
  });
  return out.join("\n") + "\n";
}
