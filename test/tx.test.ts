import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { buildLines, parseMemo, type RateSheet, type TokenInfo } from "../src/core/sheet.js";
import { planTransactions, TX_LIMIT } from "../src/core/tx.js";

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
