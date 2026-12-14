// One command, read-only, no wallet, no keys: checks the claims in the README.
//   npm run judge
// 1. Runs the unit tests.
// 2. Builds a live rate sheet (CoinGecko + Jupiter) and simulates its payout transactions on mainnet.
// 3. Re-verifies every real payout listed in proof/payouts.json against the chain and CoinGecko.
import "../src/server/env.js";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sheetHash, type RateSheet } from "../src/core/sheet.js";
import { paidState, verifyPayout } from "../src/server/verify.js";

const green = (s: string) => `\x1b[32m${s}\x1b[0m`, red = (s: string) => `\x1b[31m${s}\x1b[0m`, dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
let failed = 0;
const result = (ok: boolean, name: string, detail: string) => {
  if (!ok) failed++;
  console.log(`${ok ? green("✓") : red("✗")} ${name}\n  ${dim(detail)}`);
};

// Public mainnet wallets used only as simulated payers (no signature is made or needed).
const TOKEN_PAYER = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9";
const USDC_PAYER = "AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2";

console.log("\nAequum judge check\n");

const t = spawnSync("npx", ["vitest", "run"], { encoding: "utf8" });
const m = /Tests\s+(\d+) passed(?: \((\d+)\))?/.exec(t.stdout);
result(t.status === 0 && !!m, "Unit tests pass", m ? `${m[1]} tests` : t.stdout.slice(-400));

const sim = spawnSync("npx", ["tsx", "scripts/simulate.ts", TOKEN_PAYER, USDC_PAYER], { encoding: "utf8", timeout: 180_000 });
const lines = sim.stdout.split("\n").filter((l) => / lines \d+-\d+: /.test(l));
result(sim.status === 0 && lines.length > 0 && lines.every((l) => l.includes(": OK")), "A live payout executes on mainnet (simulated, no signature)",
  lines.length ? lines.map((l) => l.trim()).join(" | ") : (sim.stderr || sim.stdout).slice(-400));

const proofFile = join("proof", "payouts.json");
if (existsSync(proofFile)) {
  const payouts = JSON.parse(await readFile(proofFile, "utf8")) as { signature: string; note?: string }[];
  const loadSheet = async (hash: string): Promise<RateSheet | null> => {
    try {
      const s = JSON.parse(await readFile(join("proof", "sheets", `${hash}.json`), "utf8")) as RateSheet;
      return sheetHash(s) === hash ? s : null;
    } catch { return null; }
  };
  for (const p of payouts) {
    const r = await verifyPayout(p.signature, loadSheet);
    const bad = r.checks.filter((c) => c.ok === false).map((c) => c.name);
    result(r.ok, `Real payout ${p.signature.slice(0, 10)}… checks out${p.note ? ` (${p.note})` : ""}`,
      r.ok ? `${r.checks.filter((c) => c.ok).length} checks passed; lines ${r.first}-${r.last}` : `failed: ${bad.join("; ")}`);
    // The same lookup that guards against paying a line twice when a failed batch is finished.
    if (r.hash) {
      const st = await paidState(r.hash, loadSheet);
      const found = !!st && st.complete && st.unpaid.length === 0 && st.twice.length === 0 && st.paid.every((x) => x.signatures.includes(p.signature));
      result(found, `Its lines are found paid on chain by memo, each once`, st ? `${st.paid.length} of ${st.lines} lines paid, unpaid: ${st.unpaid.join(", ") || "none"}, twice: ${st.twice.join(", ") || "none"}` : "sheet not found");
    }
  }
} else {
  console.log(dim("– No real payouts listed yet in proof/payouts.json"));
}

console.log(failed ? red(`\n${failed} check(s) failed\n`) : green("\nAll checks passed\n"));
console.log(dim("Prices: Data provided by CoinGecko (https://www.coingecko.com)\n"));
process.exit(failed ? 1 : 0);
