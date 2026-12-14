// Check an Aequum payout from the terminal, without trusting the Aequum server.
//   npm run verify -- <transaction signature> [--server https://your-aequum-host] [--sheet path/to/sheet.json] [--no-refetch]
// The sheet is fetched by its hash (or read from a file); every check recomputes from it and from the chain.
import "../server/env.js";
import { readFile } from "node:fs/promises";
import { sheetHash, type RateSheet } from "../core/sheet.js";
import { verifyPayout } from "../server/verify.js";
import { loadSheet as loadLocal } from "../server/main.js";

const args = process.argv.slice(2);
const sig = args.find((a) => !a.startsWith("--") && !args[args.indexOf(a) - 1]?.match(/^--(server|sheet)$/));
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const server = opt("server") ?? process.env.AEQUUM_URL;
const sheetFile = opt("sheet");

if (!sig) {
  console.error("usage: npm run verify -- <signature> [--server URL] [--sheet FILE] [--no-refetch]");
  process.exit(2);
}

async function loadSheet(hash: string): Promise<RateSheet | null> {
  if (sheetFile) {
    const s = JSON.parse(await readFile(sheetFile, "utf8")) as RateSheet;
    return sheetHash(s) === hash ? s : null;
  }
  const local = await loadLocal(hash);
  if (local) return local;
  if (!server) return null;
  const res = await fetch(`${server.replace(/\/$/, "")}/api/sheet/${hash}`);
  if (!res.ok) return null;
  // The hash check in verifyPayout means a server can't hand back a different sheet.
  return (await res.json()) as RateSheet;
}

const r = await verifyPayout(sig, loadSheet, !args.includes("--no-refetch"));
const mark = (ok: boolean | null) => (ok === true ? "\x1b[32m✓\x1b[0m" : ok === false ? "\x1b[31m✗\x1b[0m" : "\x1b[33m–\x1b[0m");
console.log(`\nAequum payout ${sig}`);
if (r.sheet) console.log(`${r.sheet.token.symbol} at $${r.sheet.rateUsd} (${r.sheet.rule.kind === "spot" ? "spot" : `${r.sheet.rule.days}-day average`}), lines ${r.first}-${r.last} of ${r.sheet.lines.length}, sheet ${r.hash}`);
for (const c of r.checks) console.log(` ${mark(c.ok)} ${c.name}\n     ${c.detail}`);
console.log(r.ok ? "\n\x1b[32mThis payout checks out.\x1b[0m" : "\n\x1b[31mThis payout does not check out.\x1b[0m");
console.log("Prices: Data provided by CoinGecko (https://www.coingecko.com)\n");
process.exit(r.ok ? 0 : 1);
