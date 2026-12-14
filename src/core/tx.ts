// Build payout transactions from a rate sheet. Runs in the browser; the payer's wallet signs.
import {
  ComputeBudgetProgram, Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { vestInstructions } from "./vesting.js";
import {
  createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { memoText, USDC_DECIMALS, USDC_MINT, type Line, type RateSheet } from "./sheet.js";

export const MEMO_PROGRAM = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
export const TX_LIMIT = 1232;
/** Priority fee levels, in micro-lamports per compute unit. Normal is what every payout used before this setting. */
export const PRIORITY = { normal: 20_000, fast: 200_000, turbo: 1_000_000 } as const;
export type PriorityLevel = keyof typeof PRIORITY;
/** Base fee per signature, in lamports. */
export const LAMPORTS_PER_SIGNATURE = 5_000n;

export function tokenProgram(sheet: RateSheet): PublicKey {
  return sheet.token.program === "token-2022" ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
}

/**
 * Instructions that pay one line: create the recipient's accounts if needed, then transfer.
 * On a vesting sheet the token part goes into a Jupiter Lock escrow for the recipient instead;
 * `base` is the fresh keypair that names that escrow and must co-sign.
 */
export function lineInstructions(sheet: RateSheet, line: Line, base?: PublicKey): TransactionInstruction[] {
  const payer = new PublicKey(sheet.payer);
  const to = new PublicKey(line.recipient);
  const ix: TransactionInstruction[] = [];
  const send = BigInt(line.sendUnits);
  if (send > 0n && sheet.vesting) {
    if (!base) throw new Error("a vesting line needs a base key");
    ix.push(...vestInstructions(payer, to, new PublicKey(sheet.token.mint), BigInt(line.tokenUnits), sheet.vesting, base));
  } else if (send > 0n) {
    const prog = tokenProgram(sheet);
    const mint = new PublicKey(sheet.token.mint);
    const src = getAssociatedTokenAddressSync(mint, payer, false, prog);
    const dst = getAssociatedTokenAddressSync(mint, to, true, prog);
    ix.push(createAssociatedTokenAccountIdempotentInstruction(payer, dst, to, mint, prog));
    // transferChecked also works on Token-2022 fee mints: the program withholds the fee, which sendUnits covers.
    ix.push(createTransferCheckedInstruction(src, mint, dst, payer, send, sheet.token.decimals, [], prog));
  }
  const usdc = BigInt(line.usdcUnits);
  if (usdc > 0n) {
    const mint = new PublicKey(USDC_MINT);
    const src = getAssociatedTokenAddressSync(mint, payer);
    const dst = getAssociatedTokenAddressSync(mint, to, true);
    ix.push(createAssociatedTokenAccountIdempotentInstruction(payer, dst, to, mint));
    ix.push(createTransferCheckedInstruction(src, mint, dst, payer, usdc, USDC_DECIMALS));
  }
  return ix;
}

function memoIx(text: string): TransactionInstruction {
  return new TransactionInstruction({ programId: MEMO_PROGRAM, keys: [], data: new TextEncoder().encode(text) as Buffer });
}

export const cuLimitFor = (instructionCount: number) => Math.min(1_400_000, 60_000 + 40_000 * instructionCount);

function compile(payer: PublicKey, blockhash: string, ixs: TransactionInstruction[], microLamports: number = PRIORITY.normal): VersionedTransaction {
  const all = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: cuLimitFor(ixs.length) }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports }),
    ...ixs,
  ];
  return new VersionedTransaction(new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: all }).compileToV0Message());
}

function fits(payer: PublicKey, ixs: TransactionInstruction[]): boolean {
  try {
    // A signature is 64 bytes; serialize() includes the empty signature slot already.
    return compile(payer, PublicKey.default.toBase58(), ixs).serialize().length <= TX_LIMIT;
  } catch {
    return false;
  }
}

export interface Planned {
  first: number; last: number; tx: VersionedTransaction;
  /** Extra keys that must co-sign (vesting escrows). */ signers: Keypair[];
  /** Exact memo this transaction carries. */ memo: string;
  /** Compute-unit limit set on it, and the price per unit. */ cuLimit: number; microLamports: number;
}

export interface PlanOptions {
  /** Pay only these lines (1-based). Used to finish a batch that partly failed: a transaction never spans a line left out. */
  only?: Set<number>;
  priorityMicroLamports?: number;
}

/**
 * Pack lines into as few transactions as fit, in order. Each transaction carries a memo naming
 * the sheet hash and the lines it pays, so a receipt can match every transfer to its line.
 */
export function planTransactions(sheet: RateSheet, hash: string, blockhash: string, opts: PlanOptions = {}): Planned[] {
  const payer = new PublicKey(sheet.payer);
  const price = opts.priorityMicroLamports ?? PRIORITY.normal;
  const wanted = (k: number) => !opts.only || opts.only.has(k + 1);
  const out: Planned[] = [];
  let i = 0;
  while (i < sheet.lines.length) {
    if (!wanted(i)) { i++; continue; }
    let j = i;
    let ixs: TransactionInstruction[] = [];
    const signers: Keypair[] = [];
    while (j < sheet.lines.length && wanted(j)) {
      const base = sheet.vesting && BigInt(sheet.lines[j].sendUnits) > 0n ? Keypair.generate() : null;
      const next = [...ixs, ...lineInstructions(sheet, sheet.lines[j], base?.publicKey)];
      if (!fits(payer, [...next, memoIx(memoText(hash, i + 1, j + 1))])) break;
      ixs = next;
      if (base) signers.push(base);
      j++;
    }
    if (j === i) throw new Error(`line ${i + 1} does not fit in one transaction`);
    const memo = memoText(hash, i + 1, j);
    const all = [...ixs, memoIx(memo)];
    out.push({ first: i + 1, last: j, tx: compile(payer, blockhash, all, price), signers, memo, cuLimit: cuLimitFor(all.length), microLamports: price });
    i = j;
  }
  return out;
}

/** Does a (signed) transaction still carry exactly this memo? A wallet that rewrites a payout must not drop it. */
export function hasMemo(tx: VersionedTransaction, memo: string): boolean {
  const keys = tx.message.staticAccountKeys;
  return tx.message.compiledInstructions.some((ix) =>
    keys[ix.programIdIndex]?.equals(MEMO_PROGRAM) && new TextDecoder().decode(ix.data) === memo);
}

export interface CostInputs {
  /** Rent for one new recipient token account, and how many are missing. */
  ataRent: bigint; missingAtas: number;
  /** Rent for one Jupiter Lock escrow: its 296-byte escrow account plus its own token account. */
  escrowRent: bigint;
}
export interface Cost { txs: number; signatures: number; baseFee: bigint; priorityFee: bigint; accountRent: bigint; escrowRent: bigint; total: bigint }

/** Every lamport the payer spends besides the payouts themselves: fees, priority fees and rent. Upper bound. */
export function costOf(plan: Planned[], c: CostInputs): Cost {
  const signatures = plan.reduce((a, p) => a + 1 + p.signers.length, 0);
  const baseFee = BigInt(signatures) * LAMPORTS_PER_SIGNATURE;
  // Priority fee is charged on the limit requested, rounded up: price (micro-lamports) x units / 1e6.
  const priorityFee = plan.reduce((a, p) => a + (BigInt(p.microLamports) * BigInt(p.cuLimit) + 999_999n) / 1_000_000n, 0n);
  const accountRent = c.ataRent * BigInt(c.missingAtas);
  const escrowRent = c.escrowRent * BigInt(plan.reduce((a, p) => a + p.signers.length, 0));
  return { txs: plan.length, signatures, baseFee, priorityFee, accountRent, escrowRent, total: baseFee + priorityFee + accountRent + escrowRent };
}

/**
 * Only the RPC's own preflight refusal proves a transaction was never forwarded. web3.js labels every send error
 * "Simulation failed", even "node is behind", so match the RPC's wording, not the wrapper's. Anything else may land.
 */
export const neverForwarded = (e: unknown) => /Transaction simulation failed|Blockhash not found/.test((e as Error)?.message ?? "");
