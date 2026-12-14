// Optional vesting through Jupiter Lock: free (no protocol fee), open source, audited by OtterSec and Sec3.
// The instruction is encoded by hand from the program's on-chain IDL (locker 0.4.0), so the
// browser bundle needs no Anchor dependency.
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";

export const LOCK_PROGRAM = new PublicKey("LocpQgucEQHbqNABEYvBvwoxCPsSbG91A1QaQhQQqjn");
/** Anchor discriminator of create_vesting_escrow_v2, from the on-chain IDL. */
export const CREATE_V2 = Uint8Array.from([181, 155, 104, 183, 182, 128, 35, 47]);
const DAY = 86_400;

/** The schedule stored in the rate sheet. Times are unix seconds. */
export interface Vesting {
  start: number;      // vesting start, and the moment the cliff is measured from
  cliff: number;      // cliff time: the cliff part unlocks here, periods count from here
  frequency: number;  // seconds between unlocks
  periods: number;    // number of unlocks after the cliff
}

export interface VestingChoice { cliffDays: number; durationDays: number; frequencyDays: number }

export function scheduleFor(nowSec: number, c: VestingChoice): Vesting {
  if (![0, 30, 90, 180].includes(c.cliffDays)) throw new Error("cliff must be 0, 30, 90 or 180 days");
  if (![30, 90, 180, 365].includes(c.durationDays)) throw new Error("vesting must last 30, 90, 180 or 365 days");
  if (![1, 30].includes(c.frequencyDays)) throw new Error("unlocks must be daily or every 30 days");
  const periods = Math.floor(c.durationDays / c.frequencyDays);
  if (periods < 1) throw new Error("vesting must have at least one unlock");
  return { start: nowSec, cliff: nowSec + c.cliffDays * DAY, frequency: c.frequencyDays * DAY, periods };
}

/** Split a token amount into the cliff part and equal periodic parts that add up exactly. */
export function amounts(units: bigint, v: Vesting): { cliffUnlock: bigint; perPeriod: bigint } {
  const n = BigInt(v.periods);
  const perPeriod = units / n;
  if (perPeriod === 0n) throw new Error(`amount too small to vest over ${v.periods} unlocks`);
  return { cliffUnlock: units - perPeriod * n, perPeriod };
}

export function escrowFor(base: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode("escrow"), base.toBytes()], LOCK_PROGRAM)[0];
}
const EVENT_AUTHORITY = PublicKey.findProgramAddressSync([new TextEncoder().encode("__event_authority")], LOCK_PROGRAM)[0];

function u64(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, true);
  return b;
}

export interface Params { start: bigint; cliff: bigint; frequency: bigint; cliffUnlock: bigint; perPeriod: bigint; periods: bigint; updateRecipientMode: number; cancelMode: number }

export function encodeParams(p: Params): Uint8Array {
  const parts = [CREATE_V2, u64(p.start), u64(p.cliff), u64(p.frequency), u64(p.cliffUnlock), u64(p.perPeriod), u64(p.periods),
    Uint8Array.of(p.updateRecipientMode, p.cancelMode), Uint8Array.of(0) /* remaining_accounts_info: None */];
  const out = new Uint8Array(parts.reduce((a, x) => a + x.length, 0));
  let o = 0;
  for (const x of parts) { out.set(x, o); o += x.length; }
  return out;
}

export function decodeParams(data: Uint8Array): Params | null {
  if (data.length < 8 + 48 + 2 || !CREATE_V2.every((b, i) => data[i] === b)) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const r = (k: number) => v.getBigUint64(8 + k * 8, true);
  return { start: r(0), cliff: r(1), frequency: r(2), cliffUnlock: r(3), perPeriod: r(4), periods: r(5), updateRecipientMode: data[56], cancelMode: data[57] };
}

/**
 * Instructions that lock `units` of `mint` for `recipient` on the schedule. Nobody can cancel the lock
 * or change its recipient (both modes 0), so the recipient is sure to receive every unlock.
 * `base` is a fresh keypair that must also sign the transaction.
 */
export function vestInstructions(payer: PublicKey, recipient: PublicKey, mint: PublicKey, units: bigint, v: Vesting, base: PublicKey): TransactionInstruction[] {
  const escrow = escrowFor(base);
  const escrowToken = getAssociatedTokenAddressSync(mint, escrow, true, TOKEN_PROGRAM_ID);
  const { cliffUnlock, perPeriod } = amounts(units, v);
  const data = encodeParams({ start: BigInt(v.start), cliff: BigInt(v.cliff), frequency: BigInt(v.frequency), cliffUnlock, perPeriod, periods: BigInt(v.periods), updateRecipientMode: 0, cancelMode: 0 });
  const keys = [
    { pubkey: base, isSigner: true, isWritable: true },
    { pubkey: escrow, isSigner: false, isWritable: true },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: escrowToken, isSigner: false, isWritable: true },
    { pubkey: payer, isSigner: true, isWritable: true },
    { pubkey: getAssociatedTokenAddressSync(mint, payer, false, TOKEN_PROGRAM_ID), isSigner: false, isWritable: true },
    { pubkey: recipient, isSigner: false, isWritable: false },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: EVENT_AUTHORITY, isSigner: false, isWritable: false },
    { pubkey: LOCK_PROGRAM, isSigner: false, isWritable: false },
  ];
  return [
    createAssociatedTokenAccountIdempotentInstruction(payer, escrowToken, escrow, mint, TOKEN_PROGRAM_ID),
    new TransactionInstruction({ programId: LOCK_PROGRAM, keys, data: data as Buffer }),
  ];
}

/** Account positions in create_vesting_escrow_v2, for reading a confirmed transaction. */
export const ACCOUNT_INDEX = { base: 0, escrow: 1, mint: 2, escrowToken: 3, sender: 4, recipient: 6 } as const;

export function describe(v: Vesting): string {
  const days = (s: number) => Math.round(s / DAY);
  const cliff = days(v.cliff - v.start);
  const total = days(v.frequency) * v.periods;
  return `${cliff ? `${cliff}-day cliff, then ` : ""}${v.frequency === DAY ? "daily" : `every ${days(v.frequency)} days`} over ${total} days`;
}

/** When a recipient's tokens unlock: the cliff part at the cliff, then equal parts every period after it. */
export function unlockSchedule(units: bigint, v: Vesting): { cliffAt: number; cliffUnits: bigint; perPeriod: bigint; firstAt: number; lastAt: number; periods: number } {
  const { cliffUnlock, perPeriod } = amounts(units, v);
  return { cliffAt: v.cliff, cliffUnits: cliffUnlock, perPeriod, firstAt: v.cliff + v.frequency, lastAt: v.cliff + v.frequency * v.periods, periods: v.periods };
}
