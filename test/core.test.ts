import { describe, expect, it } from "vitest";
import { tokenUnitsFor, toSigString, unitsToCents, unitsToUi, usdToCents } from "../src/core/decimal.js";
import {
  avgWindow, buildLines, canonicalJson, chunkLines, computeRate, DAY, exitCostBps, gapBps, grossUp, lossBps, spotValueUsdcUnits,
  meanInWindow, memoText, parseMemo, sheetHash, transferFee, type RateSheet, type TokenInfo,
} from "../src/core/sheet.js";
import { allocate, ladderSizes, maxSafeCents } from "../src/core/split.js";

const JUP: TokenInfo = {
  mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6,
  coingeckoId: "jupiter-exchange-solana", program: "spl-token", transferFee: null,
};

describe("amounts", () => {
  it("rounds token units up, never shorting the recipient", () => {
    // $500 at $0.2 = exactly 2,500 JUP
    expect(tokenUnitsFor(50_000n, "0.2", 6)).toBe(2_500_000_000n);
    // $1 at $0.3 = 3.333333…; must round up to 3.333334
    expect(tokenUnitsFor(100n, "0.3", 6)).toBe(3_333_334n);
    // the recipient's units are always worth at least the promised cents
    for (const [c, r, d] of [[12345n, "0.000012345678", 5], [99n, "57.62", 9], [1n, "1234.5", 8]] as const) {
      const u = tokenUnitsFor(c, r, d);
      expect(unitsToCents(u, r, d)).toBeGreaterThanOrEqual(c - 1n); // value floor to cents
      expect(unitsToCents(u - 1n, r, d) < c || u === 0n).toBe(true);
    }
  });

  it("refuses sub-cent dollar amounts", () => {
    expect(() => usdToCents("1.234")).toThrow();
    expect(usdToCents("500")).toBe(50_000n);
    expect(usdToCents("0.1")).toBe(10n);
  });

  it("fixes a rate to 12 significant digits as a plain decimal", () => {
    expect(toSigString(0.19852825450079736)).toBe("0.198528254501");
    expect(toSigString(57.62)).toBe("57.62");
    expect(toSigString(0.0000123456789012345)).toBe("0.0000123456789012");
    expect(() => toSigString(0)).toThrow();
  });

  it("prints raw units with their decimals", () => {
    expect(unitsToUi(3_333_334n, 6)).toBe("3.333334");
    expect(unitsToUi(2_500_000_000n, 6)).toBe("2500");
    expect(unitsToUi(5n, 6)).toBe("0.000005");
  });
});

describe("price rule", () => {
  it("averages closed UTC days only", () => {
    const now = 20 * DAY + 3600 * 15; // 15:00 on day 20
    const w = avgWindow(now, 7);
    expect(w).toEqual({ from: 13 * DAY, to: 20 * DAY });
    const pts: [number, number][] = [[12 * DAY, 100], [13 * DAY, 1], [19 * DAY + 10, 3], [20 * DAY, 100]];
    expect(meanInWindow(pts, w.from, w.to)).toBe(2); // the two points outside are ignored
  });

  it("gives the same rate whatever order the points arrive in", () => {
    const pts: [number, number][] = Array.from({ length: 168 }, (_, i) => [i * 3600, 0.1 + Math.sin(i) / 1000]);
    const series = { endpoint: "x", params: {}, retrievedAt: "t", points: pts };
    const a = computeRate({ kind: "avg", days: 7 }, series, { from: 0, to: 7 * DAY }, 1);
    const b = computeRate({ kind: "avg", days: 7 }, { ...series, points: [...pts].reverse() }, { from: 0, to: 7 * DAY }, 1);
    expect(a).toBe(b);
  });

  it("refuses an empty window instead of guessing", () => {
    expect(() => meanInWindow([[0, 1]], 10, 20)).toThrow();
  });

  it("measures the spot gap", () => {
    expect(gapBps("0.22", "0.2")).toBe(1000);
    expect(gapBps("0.18", "0.2")).toBe(-1000);
  });
});

describe("Token-2022 transfer fees", () => {
  const fee = { bps: 270, maxFee: "1000000000" };
  it("grosses up so the recipient nets the full amount", () => {
    for (const net of [1n, 99n, 973_100n, 1_000_000_000n]) {
      const g = grossUp(net, fee);
      expect(g - transferFee(g, fee)).toBeGreaterThanOrEqual(net);
      expect(g - 1n - transferFee(g - 1n, fee)).toBeLessThan(net); // minimal
    }
  });
  it("respects the maximum fee", () => {
    const capped = { bps: 500, maxFee: "10" };
    expect(grossUp(1_000_000n, capped)).toBe(1_000_010n);
  });
  it("changes nothing without a fee", () => {
    expect(grossUp(123n, null)).toBe(123n);
  });
});

describe("lines and split", () => {
  it("splits a line between token and USDC exactly", () => {
    const [l] = buildLines([{ recipient: "R", usd: "500", tokenUsd: "320.50" }], "0.2", JUP);
    expect(l.tokenCents).toBe("32050");
    expect(l.usdcCents).toBe("17950");
    expect(l.usdcUnits).toBe("179500000");
    expect(l.tokenUnits).toBe("1602500000");
    expect(() => buildLines([{ recipient: "R", usd: "5", tokenUsd: "6" }], "0.2", JUP)).toThrow();
  });

  it("measures loss against the payout rate", () => {
    expect(lossBps(500_000n, 4_585_000_000n)).toBe(830); // $5,000 sold for $4,585 = 8.30%
    expect(lossBps(100n, 2_000_000n)).toBe(0); // a gain is not a loss
  });

  it("separates exit cost (liquidity) from the price rule", () => {
    // 1,000 tokens at spot $0.20 = $200 = 200,000,000 USDC units; a sale returning $196 costs 2%
    const value = spotValueUsdcUnits(1_000_000_000n, 6, "0.2");
    expect(value).toBe(200_000_000n);
    expect(exitCostBps(value, 196_000_000n)).toBe(200);
    expect(exitCostBps(value, 201_000_000n)).toBe(0);
  });

  it("finds the largest safe size from measured quotes", () => {
    const ladder = [
      { cents: 25_000n, lossBps: 40 },
      { cents: 50_000n, lossBps: 90 },
      { cents: 100_000n, lossBps: 210 },
      { cents: 500_000n, lossBps: 830 },
    ];
    // limit 2% falls between $500 (0.9%) and $1,000 (2.1%)
    const safe = maxSafeCents(ladder, 200);
    expect(safe).toBeGreaterThan(50_000n);
    expect(safe).toBeLessThan(100_000n);
    expect(maxSafeCents(ladder, 1_000)).toBe(500_000n); // nothing beyond the largest measured size
    expect(maxSafeCents([{ cents: 10_000n, lossBps: 400 }], 200)).toBe(5_000n);
  });

  it("never treats a bigger sale as cheaper", () => {
    const noisy = [{ cents: 100n, lossBps: 300 }, { cents: 200n, lossBps: 100 }];
    expect(maxSafeCents(noisy, 200)).toBeLessThan(100n);
  });

  it("sizes the token leg on the whole batch, not per line", () => {
    // Loss crosses 2% at $1,000 of total sales. Ten $500 lines and one $5,000 line must move the same total to USDC.
    const ladder = [{ cents: 50_000n, lossBps: 100 }, { cents: 100_000n, lossBps: 200 }, { cents: 500_000n, lossBps: 540 }];
    const safe = maxSafeCents(ladder, 200);
    const ten = allocate(Array(10).fill(50_000n), safe);
    const one = allocate([500_000n], safe);
    const sum = (a: bigint[]) => a.reduce((x, y) => x + y, 0n);
    expect(sum(ten)).toBe(sum(one));
    expect(sum(ten)).toBeLessThanOrEqual(safe);
    expect(ten.every((c) => c === ten[0])).toBe(true); // every recipient gets the same share in the token
  });

  it("pays everything in the token when the whole batch is safe", () => {
    expect(allocate([10_000n, 20_000n], 50_000n)).toEqual([10_000n, 20_000n]);
  });

  it("builds a ladder of sizes", () => {
    expect(ladderSizes(100_000n)).toEqual([5_000n, 10_000n, 25_000n, 50_000n, 100_000n]);
  });
});

describe("hash and memo", () => {
  it("hashes the same sheet the same way regardless of key order", () => {
    const a = { b: 1, a: { d: [1, { y: 2, x: 1 }], c: "s" } };
    const b = { a: { c: "s", d: [1, { x: 1, y: 2 }] }, b: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    const sheet = { v: 1, app: "aequum", lines: [] } as unknown as RateSheet;
    expect(sheetHash(sheet)).toMatch(/^[0-9a-f]{64}$/);
    expect(sheetHash({ ...sheet, createdAt: "x" } as RateSheet)).not.toBe(sheetHash(sheet));
  });

  it("round-trips the memo", () => {
    const h = "a".repeat(64);
    expect(parseMemo(memoText(h, 1, 8))).toEqual({ hash: h, first: 1, last: 8 });
    expect(parseMemo(`aequum:v1:${h}:5-2`)).toBeNull();
    expect(parseMemo("hello")).toBeNull();
  });

  it("chunks lines", () => {
    expect(chunkLines([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});
