import { describe, expect, it } from "vitest";
import bs58 from "bs58";
import { Keypair, PublicKey } from "@solana/web3.js";
import { buildLines, totals, type RateSheet, type TokenInfo } from "../src/core/sheet.js";
import { amounts, decodeParams, encodeParams, escrowFor, LOCK_PROGRAM, scheduleFor, vestInstructions } from "../src/core/vesting.js";
import { planTransactions } from "../src/core/tx.js";
import { vestedFor } from "../src/server/verify.js";

const token: TokenInfo = { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6, coingeckoId: "jupiter-exchange-solana", program: "spl-token", transferFee: null };
const pk = () => Keypair.generate().publicKey.toBase58();
const v = scheduleFor(1_765_000_000, { cliffDays: 30, durationDays: 180, frequencyDays: 30 });

function sheet(n = 3): RateSheet {
  const series = { endpoint: "/simple/price", params: {}, retrievedAt: "t", points: [] as [number, number][] };
  const lines = buildLines(Array.from({ length: n }, () => ({ recipient: pk(), usd: "100" })), "0.2", token);
  return { v: 1, app: "aequum", createdAt: "2026-12-14T00:00:00.000Z", payer: pk(), token, rule: { kind: "spot" }, window: { from: 0, to: 0 },
    series, spot: { usd: "0.2", source: series }, rateUsd: "0.2", spotGapBps: 0, exitLimitBps: 200, lines, totals: totals(lines), attribution: "Data by CoinGecko API", vesting: v };
}

describe("vesting schedule", () => {
  it("builds a cliff and monthly unlocks", () => {
    expect(v.cliff - v.start).toBe(30 * 86_400);
    expect(v.periods).toBe(6);
  });
  it("refuses odd choices", () => {
    expect(() => scheduleFor(0, { cliffDays: 7, durationDays: 180, frequencyDays: 30 })).toThrow();
  });
  it("splits amounts that add up exactly", () => {
    const { cliffUnlock, perPeriod } = amounts(500_000_001n, v);
    expect(cliffUnlock + perPeriod * 6n).toBe(500_000_001n);
    expect(cliffUnlock).toBe(500_000_001n % 6n);
  });
  it("refuses amounts too small to vest", () => {
    expect(() => amounts(5n, v)).toThrow();
  });
});

describe("Jupiter Lock instruction", () => {
  it("encodes and decodes the parameters", () => {
    const p = { start: 1n, cliff: 2n, frequency: 3n, cliffUnlock: 4n, perPeriod: 5n, periods: 6n, updateRecipientMode: 0, cancelMode: 0 };
    const data = encodeParams(p);
    expect(data.length).toBe(8 + 48 + 3);
    expect(decodeParams(data)).toEqual(p);
  });
  it("names the accounts in the program's order", () => {
    const payer = Keypair.generate().publicKey, to = Keypair.generate().publicKey, base = Keypair.generate().publicKey;
    const [ata, lock] = vestInstructions(payer, to, new PublicKey(token.mint), 600_000_000n, v, base);
    expect(lock.programId.equals(LOCK_PROGRAM)).toBe(true);
    expect(lock.keys[0].pubkey.equals(base) && lock.keys[0].isSigner).toBe(true);
    expect(lock.keys[1].pubkey.equals(escrowFor(base))).toBe(true);
    expect(lock.keys[4].pubkey.equals(payer) && lock.keys[4].isSigner).toBe(true);
    expect(lock.keys[6].pubkey.equals(to)).toBe(true);
    expect(ata.keys[2].pubkey.equals(escrowFor(base))).toBe(true);
  });
  it("packs vesting lines with their co-signers and fits the size limit", () => {
    const s = sheet(3);
    const plan = planTransactions(s, "a".repeat(64), PublicKey.default.toBase58());
    const covered = plan.reduce((a, p) => a + p.last - p.first + 1, 0);
    expect(covered).toBe(3);
    expect(plan.reduce((a, p) => a + p.signers.length, 0)).toBe(3);
    for (const p of plan) expect(p.tx.serialize().length).toBeLessThanOrEqual(1232);
  });
});

describe("receipt check for a vesting line", () => {
  function fakeTx(s: RateSheet, mutate?: (p: ReturnType<typeof decodeParams>) => void) {
    const l = s.lines[0];
    const base = Keypair.generate().publicKey;
    const [, lock] = vestInstructions(new PublicKey(s.payer), new PublicKey(l.recipient), new PublicKey(token.mint), BigInt(l.tokenUnits), s.vesting!, base);
    const p = decodeParams(lock.data)!;
    mutate?.(p);
    const escrow = escrowFor(base).toBase58();
    return {
      slot: 1, blockTime: 1,
      meta: { err: null, preTokenBalances: [], postTokenBalances: [{ accountIndex: 3, mint: token.mint, owner: escrow, uiTokenAmount: { amount: l.tokenUnits } }] },
      transaction: { message: { accountKeys: [], instructions: [{ programId: LOCK_PROGRAM.toBase58(), accounts: lock.keys.map((k) => k.pubkey.toBase58()), data: bs58.encode(encodeParams(p)) }] } },
    };
  }
  it("passes an honest lock", () => {
    const s = sheet(1);
    expect(vestedFor(fakeTx(s) as never, s, s.lines[0]).units).toBe(BigInt(s.lines[0].tokenUnits));
  });
  it("catches a cancellable lock", () => {
    const s = sheet(1);
    const r = vestedFor(fakeTx(s, (p) => { p!.cancelMode = 1; }) as never, s, s.lines[0]);
    expect(r.units).toBe(0n);
    expect(r.detail).toContain("cancelled");
  });
  it("catches a changed schedule", () => {
    const s = sheet(1);
    const r = vestedFor(fakeTx(s, (p) => { p!.cliff += 86_400n; }) as never, s, s.lines[0]);
    expect(r.detail).toContain("schedule");
  });
});

describe("a recipient's unlock schedule", () => {
  it("adds up to the locked amount and ends after the last period", async () => {
    const { unlockSchedule } = await import("../src/core/vesting.js");
    const u = unlockSchedule(600_000_005n, v);
    expect(u.cliffUnits + u.perPeriod * BigInt(u.periods)).toBe(600_000_005n);
    expect(u.cliffAt).toBe(v.start + 30 * 86_400);
    expect(u.lastAt - u.cliffAt).toBe(180 * 86_400);
  });
});
