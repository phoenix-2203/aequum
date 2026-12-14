// Promises in the recipient's own currency. A line promised in, say, naira is turned into dollars once, at
// CoinGecko's price of USDC in that currency at pricing time; every later step (the rate rule, the exit cost,
// the split) works in dollars as before. The exchange rate and the amounts are kept in the sheet, so anyone
// can recompute the dollar amounts and check the rate against CoinGecko.
import { ceilDiv, parseDecimal, toSigString } from "./decimal.js";
import type { Series } from "./sheet.js";

/** Currencies CoinGecko prices USDC in, that a payout can be promised in. */
export const CURRENCIES = {
  ngn: { symbol: "₦", name: "Nigerian naira" },
  eur: { symbol: "€", name: "Euro" },
  gbp: { symbol: "£", name: "British pound" },
  inr: { symbol: "₹", name: "Indian rupee" },
  brl: { symbol: "R$", name: "Brazilian real" },
  zar: { symbol: "R", name: "South African rand" },
  php: { symbol: "₱", name: "Philippine peso" },
  idr: { symbol: "Rp", name: "Indonesian rupiah" },
  try: { symbol: "₺", name: "Turkish lira" },
  mxn: { symbol: "MX$", name: "Mexican peso" },
  cad: { symbol: "CA$", name: "Canadian dollar" },
  aud: { symbol: "A$", name: "Australian dollar" },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;

export function isCurrency(c: unknown): c is CurrencyCode {
  return typeof c === "string" && Object.prototype.hasOwnProperty.call(CURRENCIES, c);
}

export interface Fiat {
  code: CurrencyCode;
  /** Units of the currency per US dollar, 12 significant digits: USDC's price in the currency over its price in USD. */
  perUsd: string;
  /** CoinGecko's /simple/price answer for USDC, in the currency and in USD, at pricing time. */
  source: Series & { usd: number; local: number };
  /** Each line's promise in the currency, 2 decimals at most, in line order. */
  amounts: string[];
}

/** perUsd from the two recorded prices. */
export function perUsdFrom(local: number, usd: number): string {
  if (!(local > 0) || !(usd > 0)) throw new Error("USDC has no price in this currency");
  return toSigString(local / usd);
}

/** An amount in the currency ("250000" or "1999.50") to its minor units (×100). */
export function toMinor(s: string): bigint {
  const t = String(s).trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) throw new Error(`amount must have at most 2 decimals: "${s}"`);
  const { int, scale } = parseDecimal(t);
  return int * 10n ** BigInt(2 - scale);
}

/** Dollar cents owed for an amount in the currency, rounded UP so the recipient never gets less than promised. */
export function centsFor(amount: string, perUsd: string): bigint {
  const minor = toMinor(amount);
  const { int, scale } = parseDecimal(perUsd);
  if (int === 0n) throw new Error("exchange rate is zero");
  // cents = minor / perUsd = minor * 10^scale / int
  return ceilDiv(minor * 10n ** BigInt(scale), int);
}

/** "₦250,000.00" style label. */
export function formatMoney(amount: string, code: CurrencyCode | "usd"): string {
  const sym = code === "usd" ? "$" : CURRENCIES[code].symbol;
  const n = Number(amount);
  return `${sym}${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Sum of amounts in the currency, exact, as a 2-decimal string. */
export function sumAmounts(amounts: string[]): string {
  const m = amounts.reduce((a, x) => a + toMinor(x), 0n);
  return `${m / 100n}.${(m % 100n).toString().padStart(2, "0")}`;
}
