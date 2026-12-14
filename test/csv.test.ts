import { describe, expect, it } from "vitest";
import { buildLines, totals, type RateSheet, type TokenInfo } from "../src/core/sheet.js";
import { awakenCsv, awakenDate, plainCsv } from "../src/core/csv.js";

const token: TokenInfo = { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6, coingeckoId: "jupiter-exchange-solana", program: "spl-token", transferFee: null };
const A = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", B = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
function sheet(): RateSheet {
  const series = { endpoint: "/simple/price", params: {}, retrievedAt: "t", points: [] as [number, number][] };
  const lines = buildLines([{ recipient: A, usd: "500" }, { recipient: B, usd: "120", tokenUsd: "100" }], "0.2", token);
  return { v: 1, app: "aequum", createdAt: "2026-12-14T00:00:00.000Z", payer: A, token, rule: { kind: "spot" }, window: { from: 0, to: 0 },
    series, spot: { usd: "0.2", source: series }, rateUsd: "0.2", spotGapBps: 0, exitLimitBps: 200, lines, totals: totals(lines), attribution: "Data by CoinGecko API" };
}
const tx = { first: 1, last: 2, signature: "SIG1", blockTime: 1765670400 };

describe("CSV export", () => {
  it("plain: one row per paid line with exact amounts", () => {
    const rows = plainCsv(sheet(), "h".repeat(64), [tx]).trim().split("\n");
    expect(rows).toHaveLength(3);
    expect(rows[1]).toContain(`${A},500.00,JUP`);
    expect(rows[1]).toContain(",2500,500.00,0,0.00,");
    expect(rows[2]).toContain(",500,100.00,20,20.00,");
    expect(rows[2]).toContain("https://aequum.duckdns.org/r/SIG1");
  });
  it("plain: leaves out lines no transaction paid", () => {
    expect(plainCsv(sheet(), "h", [{ ...tx, last: 1 }]).trim().split("\n")).toHaveLength(2);
  });
  it("awaken: payer rows are sent, split lines give two rows", () => {
    const rows = awakenCsv(sheet(), "h", [tx], "payer").trim().split("\n");
    expect(rows[0].startsWith("Date,Received Quantity,Received Currency")).toBe(true);
    expect(rows).toHaveLength(4);
    expect(rows[3]).toMatch(/^12\/14\/2025 00:00:00,,,,20,USDC,20\.00,/);
  });
  it("awaken: recipient file can be filtered to one wallet", () => {
    const rows = awakenCsv(sheet(), "h", [tx], "recipient", B).trim().split("\n");
    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatch(/,500,JUP,100\.00,,,,/);
  });
  it("dates in Awaken's MM/DD/YYYY HH:MM:SS UTC", () => {
    expect(awakenDate(0)).toBe("01/01/1970 00:00:00");
  });
});

describe("CSV labels", () => {
  it("adds a label column only when labels are given", () => {
    const rows = plainCsv(sheet(), "h", [tx], "https://x", { [B]: "Bob, QA" }).trim().split("\n");
    expect(rows[0].endsWith(",receipt,label")).toBe(true);
    expect(rows[1].endsWith(",")).toBe(true);
    expect(rows[2].endsWith(',"Bob, QA"')).toBe(true);
    expect(plainCsv(sheet(), "h", [tx]).split("\n")[0].endsWith(",receipt")).toBe(true);
  });
});
