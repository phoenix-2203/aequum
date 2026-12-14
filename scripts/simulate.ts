// Simulate a real payout on mainnet: builds the sheet with live data, packs the transactions,
// and asks mainnet to execute them without signatures. Usage: npm run simulate -- <payer> [usdc payer]
import "../src/server/env.js";
import { Keypair } from "@solana/web3.js";
import { buildSheet } from "../src/server/build.js";
import { buildLines, sheetHash, totals, type RateSheet } from "../src/core/sheet.js";
import { planTransactions } from "../src/core/tx.js";
import { scheduleFor } from "../src/core/vesting.js";
import { centsToUsd } from "../src/core/decimal.js";
import { rpc } from "../src/server/chain.js";

const payer = process.argv[2];
const fresh = () => Keypair.generate().publicKey.toBase58();

async function simulate(sheet: RateSheet, label: string, only?: Set<number>) {
  const hash = sheetHash(sheet);
  const { value } = await rpc<{ value: { blockhash: string } }>("getLatestBlockhash", [{ commitment: "finalized" }]);
  const plan = planTransactions(sheet, hash, value.blockhash, { only });
  for (const p of plan) {
    if (p.signers.length) p.tx.sign(p.signers);
    const b64 = Buffer.from(p.tx.serialize()).toString("base64");
    const r = await rpc<{ value: { err: unknown; logs: string[] | null; unitsConsumed?: number } }>("simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }]);
    const memo = r.value.logs?.find((l) => l.includes("aequum:v1:")) ?? "no memo log";
    console.log(`${label} lines ${p.first}-${p.last}: ${r.value.err ? "FAILED " + JSON.stringify(r.value.err) : "OK"} · ${r.value.unitsConsumed} CU · ${p.tx.serialize().length} bytes`);
    console.log(`   ${memo.slice(0, 110)}`);
    if (r.value.err) console.log(r.value.logs?.slice(-8).join("\n"));
  }
}

const built = await buildSheet({
  payer, mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", rule: { kind: "avg", days: 7 }, split: true, exitLimitBps: 200,
  lines: [{ recipient: fresh(), usd: "0.10" }, { recipient: fresh(), usd: "0.15" }, { recipient: fresh(), usd: "0.05" }],
});
console.log(`sheet ${built.hash.slice(0, 12)} rate ${built.sheet.rateUsd} · total ${built.sheet.totals.tokenUnits} JUP units`);
await simulate(built.sheet, "API sheet (token only)");
// Finishing a batch whose first line was paid: only lines 2-3 are planned, under the same sheet hash.
await simulate(built.sheet, "Resume of the same sheet (line 1 already paid)", new Set([2, 3]));

// Promised in naira: each line turned into dollars at CoinGecko's USDC price in NGN, then paid the same way.
const ngn = await buildSheet({
  payer, mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", rule: { kind: "spot" }, split: true, exitLimitBps: 200, currency: "ngn",
  lines: [{ recipient: fresh(), amount: "200" }, { recipient: fresh(), amount: "150.50" }],
});
console.log(`sheet ${ngn.hash.slice(0, 12)} · ${ngn.sheet.fiat!.perUsd} NGN per USD · lines $${ngn.sheet.lines.map((l) => (Number(l.usdCents) / 100).toFixed(2)).join(", $")}`);
await simulate(ngn.sheet, "Promised in naira (NGN)");

// The same payout, but the token part vests in Jupiter Lock: 30-day cliff, then monthly over 180 days.
// Built from the first sheet locally, so the check needs no second round of CoinGecko calls.
const vested = { sheet: { ...built.sheet, lines: buildLines(built.sheet.lines.map((l) => ({ recipient: fresh(), usd: centsToUsd(BigInt(l.usdCents)) })), built.sheet.rateUsd, built.sheet.token), vesting: scheduleFor(Math.floor(Date.now() / 1000), { cliffDays: 30, durationDays: 180, frequencyDays: 30 }) } };
vested.sheet.totals = totals(vested.sheet.lines);
await simulate(vested.sheet, "Vested in Jupiter Lock");

// Same rate with part of each line in USDC, enough lines for two transactions.
// Optional second payer for the USDC path (some wallets hold no JUP, or have a frozen USDC account).
const usdcPayer = process.argv[3] ?? payer;
const tokenUsd = usdcPayer === payer ? "0.12" : "0";
const mixedLines = buildLines(Array.from({ length: 6 }, () => ({ recipient: fresh(), usd: "0.20", tokenUsd })), built.sheet.rateUsd, built.sheet.token);
const mixed = { ...built.sheet, payer: usdcPayer, lines: mixedLines, totals: totals(mixedLines) };
await simulate(mixed, tokenUsd === "0" ? "USDC part" : "Token + USDC");
