import { describe, expect, it } from "vitest";
import { exitCostBps, exitValueUsdcUnits, poolGapBps, poolValueUsdcUnits, spotValueUsdcUnits } from "../src/core/sheet.js";
import { sizeLeg } from "../src/core/split.js";

// A pool that pays 2.5% under CoinGecko spot: $10 at spot ($0.001 x 10,000 tokens) fetches $9.75.
const ref = { inUnits: "10000000000", outUsdcUnits: "9750000", retrievedAt: "t" };
const sheet = { token: { decimals: 6 }, spot: { usd: "0.001" } };

describe("exit cost against the pool's own price", () => {
  it("reads the CoinGecko-vs-pool gap from the reference sale", () => {
    expect(poolGapBps(10_000_000_000n, 6, "0.001", ref)).toBe(256); // spot is ~2.56% above the pool
  });
  it("doesn't count that gap as a cost of selling a small amount", () => {
    const units = 50_000_000_000n; // $50 at spot
    const out = 48_750_000n; // the pool's price, no size effect
    expect(exitCostBps(spotValueUsdcUnits(units, 6, "0.001"), out)).toBe(250); // old way: looks like a 2.5% selling cost
    expect(exitCostBps(poolValueUsdcUnits(units, ref), out)).toBe(0); // against the pool: no selling cost at all
  });
  it("falls back to CoinGecko spot on older sheets without a reference sale", () => {
    expect(exitValueUsdcUnits(1_000_000_000n, sheet)).toBe(1_000_000n);
    expect(exitValueUsdcUnits(1_000_000_000n, { ...sheet, poolRef: ref })).toBe(975_000n);
  });
});

describe("one sizing routine for the app and the calculator", () => {
  // Selling cost grows 1% per $1,000.
  const costAt = async (c: bigint) => ({ exitCostBps: Number(c) / 1000 });
  it("keeps the whole leg within the limit and shares it equally", async () => {
    const r = await sizeLeg(Array(10).fill(50_000n), 200, true, costAt);
    const leg = r.parts.reduce((a, c) => a + c, 0n);
    expect(leg).toBeLessThanOrEqual(200_000n);
    expect(leg).toBeGreaterThan(150_000n);
    expect(new Set(r.parts).size).toBe(1);
  });
  it("gives one line and many lines of the same total the same leg", async () => {
    const one = await sizeLeg([500_000n], 200, true, costAt);
    const ten = await sizeLeg(Array(10).fill(50_000n), 200, true, costAt);
    expect(one.parts[0]).toBe(ten.parts.reduce((a, c) => a + c, 0n));
  });
  it("pays everything in the token when the split is off", async () => {
    expect((await sizeLeg([500_000n], 200, false, costAt)).parts).toEqual([500_000n]);
  });
});
