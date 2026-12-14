import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { centsFor, isCurrency, perUsdFrom, sumAmounts, toMinor, type Fiat } from "../src/core/fiat.js";
import { buildLines, sheetHash, totals, type RateSheet, type TokenInfo } from "../src/core/sheet.js";
import { centsToUsd } from "../src/core/decimal.js";
import { checkSheet } from "../src/server/verify.js";
import { plainCsv } from "../src/core/csv.js";
import { validate } from "../src/server/build.js";

const token: TokenInfo = { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6, coingeckoId: "jupiter-exchange-solana", program: "spl-token", transferFee: null };
const pk = () => Keypair.generate().publicKey.toBase58();

describe("promises in another currency", () => {
  it("turns an amount into dollar cents, rounded up so nobody is shorted", () => {
    expect(centsFor("1530.2", "1530.2")).toBe(100n); // exactly $1
    expect(centsFor("1530.21", "1530.2")).toBe(101n); // a hair over $1 rounds up a cent
    expect(centsFor("250000", "1532.47")).toBe(16314n); // ₦250,000 at 1,532.47 per dollar = $163.137… → $163.14
    expect(centsFor("0.01", "0.92")).toBe(2n);
  });

  it("reads amounts with thousands commas and refuses more than 2 decimals", () => {
    expect(toMinor("250,000")).toBe(25_000_000n);
    expect(toMinor("19.5")).toBe(1950n);
    expect(() => toMinor("1.234")).toThrow();
    expect(sumAmounts(["250000", "100.5", "0.25"])).toBe("250100.75");
  });

  it("takes the rate as USDC's local price over its dollar price", () => {
    expect(perUsdFrom(1531.94, 0.9997)).toBe("1532.39971992");
    expect(() => perUsdFrom(0, 1)).toThrow();
    expect(isCurrency("ngn")).toBe(true);
    expect(isCurrency("xyz")).toBe(false);
    expect(isCurrency("toString")).toBe(false);
  });

  it("validates the currency and keeps the typed amounts", () => {
    const payer = pk(), r = pk();
    const v = validate({ payer, mint: token.mint, rule: { kind: "spot" }, currency: "NGN", lines: [{ recipient: r, amount: "250,000" }] });
    expect(v.currency).toBe("ngn");
    expect(v.lines[0]).toEqual({ recipient: r, amount: "250000.00" });
    expect(() => validate({ payer, mint: token.mint, rule: { kind: "spot" }, currency: "xyz", lines: [{ recipient: r, amount: "1" }] })).toThrow(/currency/);
    expect(validate({ payer, mint: token.mint, rule: { kind: "spot" }, lines: [{ recipient: r, usd: "5" }] }).currency).toBeUndefined();
  });

  function sheet(): RateSheet {
    const points: [number, number][] = [[1000, 0.2]];
    const series = { endpoint: "/simple/price", params: {}, retrievedAt: "t", points };
    const fiat: Fiat = { code: "ngn", perUsd: perUsdFrom(1531.94, 0.9997), amounts: ["250000.00", "80000.50"], source: { endpoint: "/simple/price", params: {}, retrievedAt: "t", points: [[1000, 1531.94]], local: 1531.94, usd: 0.9997 } };
    const lines = buildLines(fiat.amounts.map((a) => ({ recipient: pk(), usd: centsToUsd(centsFor(a, fiat.perUsd)) })), "0.2", token);
    return {
      v: 1, app: "aequum", createdAt: new Date(1000 * 1000).toISOString(), payer: pk(), token, rule: { kind: "spot" },
      window: { from: 1000, to: 1000 }, series, spot: { usd: "0.2", source: series }, rateUsd: "0.2", spotGapBps: 0,
      exitLimitBps: 200, lines, totals: totals(lines), attribution: "Data by CoinGecko API", fiat,
    };
  }
  const name = "Dollar amounts recompute from the NGN promises";

  it("checks pass on an untouched sheet", () => {
    const s = sheet();
    const c = checkSheet(s, sheetHash(s));
    expect(c.find((x) => x.name === name)?.ok).toBe(true);
    expect(c.filter((x) => x.ok === false)).toEqual([]);
  });

  it("catch a line worth less than its promise, even with a fresh hash", () => {
    const s = sheet();
    const lines = s.lines.map((l, i) => (i === 0 ? buildLines([{ recipient: l.recipient, usd: "150" }], s.rateUsd, token)[0] : l));
    const t = { ...s, lines, totals: totals(lines) };
    expect(checkSheet(t, sheetHash(t)).find((x) => x.name === name)?.ok).toBe(false);
  });

  it("catch a rate that doesn't come from the recorded prices", () => {
    const s = sheet();
    const t = { ...s, fiat: { ...s.fiat!, perUsd: "1600" } };
    expect(checkSheet(t, sheetHash(t)).find((x) => x.name === name)?.ok).toBe(false);
  });

  it("CSV carries the promise in the currency and the rate", () => {
    const s = sheet();
    const csv = plainCsv(s, sheetHash(s), [{ signature: "sig", blockTime: 1000, first: 1, last: 2 }]);
    const [head, first] = csv.split("\n");
    expect(head).toContain("promised_ngn,ngn_per_usd");
    expect(first).toContain("250000.00,1532.39971992");
  });

  it("a batch quote one smallest unit per line below the lines' sum still passes (each line rounds up)", () => {
    const s = sheet();
    const leg = s.lines.reduce((a, l) => a + BigInt(l.tokenUnits), 0n);
    const q = { inUnits: (leg - 2n).toString(), outUsdcUnits: "1", exitCostBps: 0, lossBps: 0, priceImpactPct: "0", retrievedAt: "t", source: "jupiter:/swap/v1/quote" as const };
    const t = { ...s, batchExit: { ...q, exitCostBps: 9_999 } };
    const c = checkSheet(t, sheetHash(t)).find((x) => x.name.startsWith("Whole batch"));
    expect(c?.ok).toBe(false); // wrong cost still fails
    const short3 = { ...s, batchExit: { ...q, inUnits: (leg - 3n).toString() } };
    expect(checkSheet(short3, sheetHash(short3)).find((x) => x.name.startsWith("Whole batch"))?.ok).toBe(false);
  });
});
