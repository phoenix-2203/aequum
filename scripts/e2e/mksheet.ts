// Build a canned /api/sheet answer for the UI test: a real-shaped sheet whose payer is the test wallet.
import { Keypair } from "@solana/web3.js";
import { buildLines, sheetHash, totals, type RateSheet } from "../../src/core/sheet.js";
const [payer, n, recipFile] = [process.argv[2], Number(process.argv[3]), process.argv[4]];
const token = { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6, coingeckoId: "jupiter-exchange-solana", program: "spl-token" as const, transferFee: null };
const recips = Array.from({ length: n }, () => Keypair.generate().publicKey.toBase58());
const lines = buildLines(recips.map((r) => ({ recipient: r, usd: "25" })), "0.2", token);
const now = Date.now(), sec = Math.floor(now / 1000);
const series = { endpoint: "/simple/price", params: {}, retrievedAt: new Date(now).toISOString(), points: [[sec, 0.2]] as [number, number][] };
const sheet: RateSheet = { v: 1, app: "aequum", createdAt: new Date(now).toISOString(), payer, token, rule: { kind: "spot" }, window: { from: sec, to: sec },
  series, spot: { usd: "0.2", source: series }, rateUsd: "0.2", spotGapBps: 0, exitLimitBps: 200, lines, totals: totals(lines), attribution: "Data by CoinGecko API" };
const { writeFileSync } = await import("node:fs"); // recipients for the test to paste
writeFileSync(recipFile, recips.map((r) => `${r}, 25`).join("\n"));
console.log(JSON.stringify({ sheet, hash: sheetHash(sheet), warnings: [], ladder: [{ usd: "500.00", exitCostPct: "0.10" }] }));
