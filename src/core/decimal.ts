// Exact decimal helpers. Money and token amounts never go through floats:
// a rate is fixed to a decimal string once, and every amount after that is BigInt math.

/** Round a positive float to `sig` significant digits and return a plain decimal string (no exponent). */
export function toSigString(x: number, sig = 12): string {
  if (!Number.isFinite(x) || x <= 0) throw new Error(`price must be a positive finite number, got ${x}`);
  const exp = Math.floor(Math.log10(x));
  const decimals = Math.max(0, sig - 1 - exp);
  // toFixed is exact for the digits it prints; cap at 100 (JS limit).
  let s = x.toFixed(Math.min(decimals, 100));
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s;
}

/** Parse a non-negative decimal string into { int, scale } with value = int / 10^scale. */
export function parseDecimal(s: string): { int: bigint; scale: number } {
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`not a plain decimal: ${s}`);
  const [whole, frac = ""] = s.split(".");
  return { int: BigInt(whole + frac), scale: frac.length };
}

/** USD amount string ("500" or "499.99") to integer cents. More than 2 decimals is refused. */
export function usdToCents(s: string): bigint {
  const t = s.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(t)) throw new Error(`USD amount must have at most 2 decimals: "${s}"`);
  const { int, scale } = parseDecimal(t);
  return int * 10n ** BigInt(2 - scale);
}

export function centsToUsd(c: bigint): string {
  const neg = c < 0n;
  const a = neg ? -c : c;
  const s = `${a / 100n}.${(a % 100n).toString().padStart(2, "0")}`;
  return neg ? `-${s}` : s;
}

/** ceil(a / b) for positive BigInts. */
export function ceilDiv(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Error("division by non-positive");
  return (a + b - 1n) / b;
}

/**
 * Raw token units owed for `cents` at `rateUsd` dollars per token.
 * Always rounds UP to the token's smallest unit, so rounding never shorts the recipient.
 */
export function tokenUnitsFor(cents: bigint, rateUsd: string, decimals: number): bigint {
  const { int: rateInt, scale } = parseDecimal(rateUsd);
  if (rateInt === 0n) throw new Error("rate is zero");
  // units = cents/100 * 10^decimals / (rateInt / 10^scale)
  const num = cents * 10n ** BigInt(decimals) * 10n ** BigInt(scale);
  const den = 100n * rateInt;
  return ceilDiv(num, den);
}

/** Raw units to a display string with all decimals kept. */
export function unitsToUi(units: bigint, decimals: number): string {
  const s = units.toString().padStart(decimals + 1, "0");
  if (decimals === 0) return s;
  const whole = s.slice(0, -decimals);
  const frac = s.slice(-decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

/** USD value (in cents, rounded down) of raw units at a rate. */
export function unitsToCents(units: bigint, rateUsd: string, decimals: number): bigint {
  const { int: rateInt, scale } = parseDecimal(rateUsd);
  return (units * rateInt * 100n) / (10n ** BigInt(decimals) * 10n ** BigInt(scale));
}
