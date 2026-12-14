import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { buildLines, sheetHash, totals, type RateSheet, type TokenInfo } from "../src/core/sheet.js";
import { checkSheet, decimalsCheck, spotMatchesHistory } from "../src/server/verify.js";

const token: TokenInfo = { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6, coingeckoId: "jupiter-exchange-solana", program: "spl-token", transferFee: null };
const pk = () => Keypair.generate().publicKey.toBase58();

function sheet(): RateSheet {
  const points: [number, number][] = Array.from({ length: 168 }, (_, i) => [i * 3600, 0.2 + (i % 7) / 1000]);
  const series = { endpoint: "/coins/x/market_chart/range", params: {}, retrievedAt: "t", points };
  const rateUsd = "0.203"; // mean of the points above
  const lines = buildLines([{ recipient: pk(), usd: "500" }, { recipient: pk(), usd: "120", tokenUsd: "100" }], rateUsd, token);
  return {
    v: 1, app: "aequum", createdAt: "1970-01-08T12:00:00.000Z" /* the 7 closed days before it are [0, 7 days) */, payer: pk(), token, rule: { kind: "avg", days: 7 },
    window: { from: 0, to: 7 * 86_400 }, series, spot: { usd: "0.203", source: series }, rateUsd, spotGapBps: 0,
    exitLimitBps: 200, lines, totals: totals(lines), attribution: "Data by CoinGecko API",
  };
}

describe("receipt checks", () => {
  it("pass on an untouched sheet", () => {
    const s = sheet();
    const failed = checkSheet(s, sheetHash(s)).filter((c) => c.ok === false);
    expect(failed).toEqual([]);
  });

  it("catch a changed rate", () => {
    const s = sheet();
    const h = sheetHash(s);
    const failed = checkSheet({ ...s, rateUsd: "0.19" }, h).filter((c) => !c.ok).map((c) => c.name);
    expect(failed).toContain("Sheet matches the hash on chain");
    expect(failed).toContain("Rate recomputes from the recorded prices");
    expect(failed).toContain("Every amount recomputes from the rate (rounded up)");
  });

  it("catch a changed amount even with a fresh hash", () => {
    const s = sheet();
    const lines = s.lines.map((l, i) => (i === 0 ? { ...l, tokenUnits: (BigInt(l.tokenUnits) - 1n).toString() } : l));
    const t = { ...s, lines, totals: totals(lines) };
    const failed = checkSheet(t, sheetHash(t)).filter((c) => !c.ok).map((c) => c.name);
    expect(failed).toEqual(["Every amount recomputes from the rate (rounded up)"]);
  });

  it("catch a changed price history", () => {
    const s = sheet();
    const t = { ...s, series: { ...s.series, points: s.series.points.map(([x, p]) => [x, p * 1.1] as [number, number]) } };
    const failed = checkSheet(t, sheetHash(t)).filter((c) => !c.ok).map((c) => c.name);
    expect(failed).toContain("Rate recomputes from the recorded prices");
  });
});

// A payer can hand anyone a sheet of their own making (npm run verify --sheet, or their own server). These are
// the ways such a sheet could underpay while every older check still passed.
describe("receipt checks on a sheet the payer made up", () => {
  const failedOn = (t: RateSheet) => checkSheet(t, sheetHash(t)).filter((c) => c.ok === false).map((c) => c.name);

  it("catch a lucky window from another week", () => {
    const s = sheet();
    const w = { from: s.window.from + 3 * 86_400, to: s.window.to + 3 * 86_400 };
    const points = s.series.points.map(([t, p]) => [t + 3 * 86_400, p] as [number, number]);
    expect(failedOn({ ...s, window: w, series: { ...s.series, points } })).toEqual(["Price window is the rule's window for the pricing date"]);
  });

  it("catch a spot sheet whose window isn't its pricing moment", () => {
    const s = sheet();
    const t = { ...s, rule: { kind: "spot" as const }, window: { from: 5, to: 5 }, rateUsd: s.spot.usd };
    expect(failedOn(t)).toContain("Price window is the rule's window for the pricing date");
  });

  it("catch one recipient listed twice, so one transfer can't count for two lines", () => {
    const s = sheet();
    const lines = [s.lines[0], { ...s.lines[0] }];
    expect(failedOn({ ...s, lines, totals: totals(lines) })).toEqual(["Every line pays a different recipient"]);
  });

  it("catch understated decimals using the chain's own balances", () => {
    const s = sheet();
    const tx = (d: number) => ({ meta: { err: null, preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, mint: s.token.mint, uiTokenAmount: { amount: "1", decimals: d } }] } }) as never;
    expect(decimalsCheck(tx(6), s)?.ok).toBe(true);
    expect(decimalsCheck(tx(9), s)?.ok).toBe(false);
    expect(decimalsCheck({ meta: { preTokenBalances: [], postTokenBalances: [] } } as never, s)).toBeNull(); // nothing to compare
  });

  it("catch a made-up spot price, and accept a real one", () => {
    const at = 1_797_277_824;
    const fiveMin: [number, number][] = [[at - 324, 0.193947], [at - 24, 0.193708], [at + 276, 0.193768]];
    expect(spotMatchesHistory(0.193922, at, fiveMin).ok).toBe(true);
    expect(spotMatchesHistory(0.21, at, fiveMin).ok).toBe(false); // 8% high: the payer would pay 8% fewer tokens
    expect(spotMatchesHistory(0.18, at, fiveMin).ok).toBe(false);
    expect(spotMatchesHistory(0.19, at, [[at - 7200, 0.19]]).ok).toBeNull(); // no nearby prices: not judged
  });

  it("don't fail an honest old receipt on hourly data", () => {
    const at = 1_797_277_824;
    // After a day CoinGecko serves hourly prices: one point near the spot, and a volatile token moved 5% since.
    expect(spotMatchesHistory(0.0011, at, [[at - 600, 0.00105]]).ok).toBeNull();
  });
});
