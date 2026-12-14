import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { buildLines, sheetHash, totals, type RateSheet, type TokenInfo } from "../src/core/sheet.js";
import { checkSheet } from "../src/server/verify.js";

const token: TokenInfo = { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6, coingeckoId: "jupiter-exchange-solana", program: "spl-token", transferFee: null };
const pk = () => Keypair.generate().publicKey.toBase58();

function sheet(): RateSheet {
  const points: [number, number][] = Array.from({ length: 168 }, (_, i) => [i * 3600, 0.2 + (i % 7) / 1000]);
  const series = { endpoint: "/coins/x/market_chart/range", params: {}, retrievedAt: "t", points };
  const rateUsd = "0.203"; // mean of the points above
  const lines = buildLines([{ recipient: pk(), usd: "500" }, { recipient: pk(), usd: "120", tokenUsd: "100" }], rateUsd, token);
  return {
    v: 1, app: "aequum", createdAt: "2026-12-14T00:00:00.000Z", payer: pk(), token, rule: { kind: "avg", days: 7 },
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
