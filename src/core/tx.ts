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
const PRIORITY_MICRO_LAMPORTS = 20_000;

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

function compile(payer: PublicKey, blockhash: string, ixs: TransactionInstruction[]): VersionedTransaction {
  const all = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 + 40_000 * ixs.length }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }),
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

export interface Planned { first: number; last: number; tx: VersionedTransaction; /** Extra keys that must co-sign (vesting escrows). */ signers: Keypair[] }

/**
 * Pack lines into as few transactions as fit, in order. Each transaction carries a memo naming
 * the sheet hash and the lines it pays, so a receipt can match every transfer to its line.
 */
export function planTransactions(sheet: RateSheet, hash: string, blockhash: string): Planned[] {
  const payer = new PublicKey(sheet.payer);
  const out: Planned[] = [];
  let i = 0;
  while (i < sheet.lines.length) {
    let j = i;
    let ixs: TransactionInstruction[] = [];
    const signers: Keypair[] = [];
    while (j < sheet.lines.length) {
      const base = sheet.vesting && BigInt(sheet.lines[j].sendUnits) > 0n ? Keypair.generate() : null;
      const next = [...ixs, ...lineInstructions(sheet, sheet.lines[j], base?.publicKey)];
      if (!fits(payer, [...next, memoIx(memoText(hash, i + 1, j + 1))])) break;
      ixs = next;
      if (base) signers.push(base);
      j++;
    }
    if (j === i) throw new Error(`line ${i + 1} does not fit in one transaction`);
    out.push({ first: i + 1, last: j, tx: compile(payer, blockhash, [...ixs, memoIx(memoText(hash, i + 1, j))]), signers });
    i = j;
  }
  return out;
}
