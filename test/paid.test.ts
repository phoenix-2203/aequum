import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { buildLines, totals, type RateSheet, type TokenInfo } from "../src/core/sheet.js";
import { matching, paidState, tally, type Receipt, type SigInfo } from "../src/server/verify.js";

const token: TokenInfo = { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6, coingeckoId: "x", program: "spl-token", transferFee: null };
const pk = () => Keypair.generate().publicKey.toBase58();
const H = "ab".repeat(32), OTHER = "cd".repeat(32);

function sheet(n: number): RateSheet {
  const lines = buildLines(Array.from({ length: n }, () => ({ recipient: pk(), usd: "10" })), "0.2", token);
  return { createdAt: "2026-12-14T20:00:00.000Z", payer: pk(), token, lines, totals: totals(lines) } as unknown as RateSheet;
}
const made = Date.parse("2026-12-14T20:00:00.000Z") / 1000;

describe("which lines of a sheet are already paid", () => {
  it("finds only successful transactions that carry this sheet's memo", () => {
    const sigs: SigInfo[] = [
      { signature: "a", memo: `[89] aequum:v1:${H}:1-4`, err: null },
      { signature: "b", memo: `[89] aequum:v1:${H}:5-8`, err: { InstructionError: [3, "x"] } }, // failed: pays nothing
      { signature: "c", memo: `[89] aequum:v1:${OTHER}:1-2`, err: null },                   // another sheet
      { signature: "d", memo: null, err: null },
    ];
    expect(matching(sigs, H)).toEqual(["a"]);
  });

  it("lists paid, unpaid and twice-paid lines", () => {
    const st = tally(6, [{ signature: "a", paidLines: [1, 2, 3] }, { signature: "b", paidLines: [3] }, { signature: "c" }], true, H);
    expect(st.unpaid).toEqual([4, 5, 6]);
    expect(st.twice).toEqual([3]);
    expect(st.paid.find((p) => p.line === 3)?.signatures).toEqual(["a", "b"]);
  });

  it("counts a line as paid only when its transfer checked out, and says when history was cut short", async () => {
    const s = sheet(8);
    const sigs: SigInfo[] = [
      { signature: "t1", memo: `aequum:v1:${H}:1-4`, err: null, blockTime: made + 30 },
      { signature: "t2", memo: `aequum:v1:${H}:5-8`, err: null, blockTime: made + 31 },
    ];
    // t2's memo claims lines 5-8, but only 5 and 6 actually arrived.
    const verify = async (sig: string) => ({ signature: sig, paidLines: sig === "t1" ? [1, 2, 3, 4] : [5, 6] }) as Receipt;
    const st = await paidState(H, async () => s, { signatures: async () => sigs, verify: verify as never });
    expect(st?.unpaid).toEqual([7, 8]);
    expect(st?.complete).toBe(true);
    const full = Array.from({ length: 1000 }, (_, i) => ({ signature: `x${i}`, memo: null, err: null, blockTime: made + 100 }));
    const cut = await paidState(H, async () => s, { signatures: async () => full, verify: verify as never });
    expect(cut?.complete).toBe(false); // 1,000 newer transactions: can't be sure nothing older paid this sheet
  });

  it("returns nothing for an unknown sheet", async () => {
    expect(await paidState(H, async () => null, { signatures: async () => [], verify: (async () => ({})) as never })).toBeNull();
  });
});
