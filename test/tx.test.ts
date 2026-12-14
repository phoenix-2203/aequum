import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { buildLines, memoText, parseMemo, type RateSheet, type TokenInfo } from "../src/core/sheet.js";
import { costOf, hasMemo, planTransactions, PRIORITY, TX_LIMIT } from "../src/core/tx.js";

const token: TokenInfo = { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6, coingeckoId: "x", program: "spl-token", transferFee: null };
const pk = () => Keypair.generate().publicKey.toBase58();

function sheetWith(n: number, split: boolean): RateSheet {
  const lines = buildLines(Array.from({ length: n }, () => ({ recipient: pk(), usd: "10", tokenUsd: split ? "6" : "10" })), "0.2", token);
  return { payer: pk(), token, lines } as unknown as RateSheet;
}

describe("transaction packing", () => {
  for (const [n, split] of [[1, false], [9, false], [20, false], [7, true], [20, true]] as const) {
    it(`packs ${n} lines${split ? " with USDC splits" : ""} into transactions under the size limit`, () => {
      const s = sheetWith(n, split);
      const plan = planTransactions(s, "ab".repeat(32), "11111111111111111111111111111111");
      expect(plan[0].first).toBe(1);
      expect(plan.at(-1)!.last).toBe(n);
      for (let k = 1; k < plan.length; k++) expect(plan[k].first).toBe(plan[k - 1].last + 1);
      for (const p of plan) {
        expect(p.tx.serialize().length).toBeLessThanOrEqual(TX_LIMIT);
        const memo = p.tx.message.compiledInstructions.map((ix) => new TextDecoder().decode(ix.data)).find((d) => d.startsWith("aequum:v1:"));
        expect(parseMemo(memo!)).toEqual({ hash: "ab".repeat(32), first: p.first, last: p.last });
      }
      console.log(`${n} lines${split ? " (split)" : ""}: ${plan.length} tx, sizes ${plan.map((p) => p.tx.serialize().length).join(",")}`);
    });
  }
});

describe("finishing a batch that partly failed", () => {
  it("plans only the unpaid lines, and never lets one transaction span a paid line", () => {
    const s = sheetWith(20, false);
    const only = new Set([3, 4, 5, 9, 17, 18, 19, 20]);
    const plan = planTransactions(s, "cd".repeat(32), "11111111111111111111111111111111", { only });
    const covered = plan.flatMap((p) => Array.from({ length: p.last - p.first + 1 }, (_, k) => p.first + k));
    expect(covered).toEqual([...only]);
    for (const p of plan) {
      for (let k = p.first; k <= p.last; k++) expect(only.has(k)).toBe(true);
      expect(hasMemo(p.tx, memoText("cd".repeat(32), p.first, p.last))).toBe(true);
    }
  });
  it("plans nothing when every line is paid", () => {
    expect(planTransactions(sheetWith(3, false), "ab".repeat(32), "11111111111111111111111111111111", { only: new Set() })).toEqual([]);
  });
});

describe("memo guard", () => {
  it("notices a transaction whose memo was changed or dropped", () => {
    const [p] = planTransactions(sheetWith(2, false), "ab".repeat(32), "11111111111111111111111111111111");
    expect(hasMemo(p.tx, p.memo)).toBe(true);
    expect(hasMemo(p.tx, memoText("ef".repeat(32), 1, 2))).toBe(false);
  });
});

describe("fee and rent estimate", () => {
  it("adds base fees, priority fees and rent, using the rent measured on the real vested payout", () => {
    const s = sheetWith(3, false);
    const fast = planTransactions(s, "ab".repeat(32), "11111111111111111111111111111111", { priorityMicroLamports: PRIORITY.fast });
    expect(fast).toHaveLength(1);
    const c = costOf(fast, { ataRent: 754_475n, missingAtas: 2, escrowRent: 0n });
    expect(c.signatures).toBe(1);
    expect(c.baseFee).toBe(5_000n);
    expect(c.priorityFee).toBe((200_000n * BigInt(fast[0].cuLimit) + 999_999n) / 1_000_000n);
    expect(c.accountRent).toBe(1_508_950n);
    expect(c.total).toBe(c.baseFee + c.priorityFee + c.accountRent);
  });
  it("counts each vesting escrow's co-signature and rent", () => {
    const s = { ...sheetWith(2, false), vesting: { start: 1, cliff: 1, frequency: 86_400, periods: 30 } } as RateSheet;
    const plan = planTransactions(s, "ab".repeat(32), "11111111111111111111111111111111");
    const c = costOf(plan, { ataRent: 754_475n, missingAtas: 0, escrowRent: 754_475n + 1_091_800n });
    expect(c.signatures).toBe(plan.length + 2);
    expect(c.escrowRent).toBe(2n * 1_846_275n); // measured: 1,846,275 lamports per vested line on mainnet
  });
});

describe("send errors", () => {
  it("treats only the RPC's preflight refusal as never sent", async () => {
    const { neverForwarded } = await import("../src/core/tx.js");
    // Both are wrapped by web3.js as "Simulation failed. Message: ..."; only the first proves nothing was forwarded.
    expect(neverForwarded(new Error("Simulation failed. Message: Transaction simulation failed: Error processing Instruction 3"))).toBe(true);
    expect(neverForwarded(new Error("Simulation failed. Message: Blockhash not found."))).toBe(true);
    expect(neverForwarded(new Error("Simulation failed. Message: Node is behind by 42 slots."))).toBe(false);
    expect(neverForwarded(new TypeError("Failed to fetch"))).toBe(false);
  });
});
