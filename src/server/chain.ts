// Solana RPC and Jupiter quotes.
import { DataError } from "./coingecko.js";

export const RPC_URL = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
const SPL = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/**
 * One JSON-RPC call. Retries rate limits and server errors with backoff (the public endpoint throttles hard),
 * and turns a non-JSON answer into a clear error instead of a parse failure.
 */
export async function rpc<T>(method: string, params: unknown[], fetchImpl: typeof fetch = fetch, waits = [500, 1_500, 4_000]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(RPC_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      if (attempt < waits.length) { await new Promise((r) => setTimeout(r, waits[attempt])); continue; }
      throw new DataError(`Solana RPC unreachable (${method}): ${(e as Error).message}`, 503);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < waits.length) {
      await new Promise((r) => setTimeout(r, waits[attempt]));
      continue;
    }
    let j: { result?: T; error?: { message: string } };
    try { j = (await res.json()) as typeof j; } catch {
      throw new DataError(`Solana RPC ${method} answered ${res.status} without JSON${res.status === 429 ? ": rate limited, try again in a minute or set SOLANA_RPC_URL" : ""}`, 503);
    }
    if (j.error) throw new DataError(`Solana RPC ${method}: ${j.error.message}`);
    return j.result as T;
  }
}

export interface MintFacts {
  decimals: number;
  program: "spl-token" | "token-2022";
  transferFee: { bps: number; maxFee: string } | null;
  /** Reasons this mint can't be paid out safely by a plain transfer. */
  blockers: string[];
}

export type Ext = { extension: string; state: Record<string, unknown> };

/** Read the mint from chain: decimals, program, and Token-2022 extensions that change a transfer. */
export async function mintFacts(mint: string): Promise<MintFacts> {
  const r = await rpc<{ value: { owner: string; data: { parsed?: { type: string; info: { decimals: number; extensions?: Ext[] } } } } | null }>(
    "getAccountInfo", [mint, { encoding: "jsonParsed" }],
  );
  if (!r.value) throw new DataError(`${mint} is not an account on mainnet`, 404);
  const owner = r.value.owner;
  if (owner !== SPL && owner !== T22) throw new DataError(`${mint} is not a token mint`, 400);
  const info = r.value.data.parsed?.info;
  if (!info || r.value.data.parsed?.type !== "mint") throw new DataError(`${mint} is not a token mint`, 400);
  return factsFrom(owner, info);
}

/** The payout-relevant facts in a parsed mint account. */
export function factsFrom(owner: string, info: { decimals: number; extensions?: Ext[] }): MintFacts {
  const exts = info.extensions ?? [];
  const blockers: string[] = [];
  let transferFee: MintFacts["transferFee"] = null;
  for (const e of exts) {
    if (e.extension === "transferFeeConfig") {
      // Use the higher of the current and scheduled fee, so a fee change mid-batch can't short anyone.
      const s = e.state as { olderTransferFee: Fee; newerTransferFee: Fee };
      const bps = Math.max(s.olderTransferFee.transferFeeBasisPoints, s.newerTransferFee.transferFeeBasisPoints);
      const maxFee = BigInt(Math.max(Number(s.olderTransferFee.maximumFee), Number(s.newerTransferFee.maximumFee)));
      if (bps > 0) transferFee = { bps, maxFee: maxFee.toString() };
    }
    if (e.extension === "transferHook" && (e.state as { programId?: string | null }).programId)
      blockers.push("it runs a transfer hook program on every transfer");
    if (e.extension === "nonTransferable") blockers.push("it is non-transferable");
    if (e.extension === "pausableConfig" && (e.state as { paused?: boolean }).paused) blockers.push("transfers are paused");
    // New token accounts would start frozen, so the transfer to a recipient without one fails mid-batch.
    if (e.extension === "defaultAccountState" && (e.state as { accountState?: string }).accountState === "frozen")
      blockers.push("new token accounts start frozen, so recipients without an account can't receive it");
  }
  return { decimals: info.decimals, program: owner === T22 ? "token-2022" : "spl-token", transferFee, blockers };
}
type Fee = { transferFeeBasisPoints: number; maximumFee: number | string };

export interface JupQuote { outAmount: string; priceImpactPct: string }

/** What selling `units` of `mint` for USDC returns right now. */
export async function quoteSell(mint: string, units: bigint, usdcMint: string): Promise<JupQuote> {
  const url = new URL("https://lite-api.jup.ag/swap/v1/quote");
  url.searchParams.set("inputMint", mint);
  url.searchParams.set("outputMint", usdcMint);
  url.searchParams.set("amount", units.toString());
  url.searchParams.set("slippageBps", "50");
  url.searchParams.set("swapMode", "ExactIn");
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (res.status === 429) { await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt)); continue; }
    const j = (await res.json()) as JupQuote & { error?: string };
    if (!res.ok || j.error) throw new DataError(`Jupiter quote failed: ${j.error ?? res.status}`);
    return j;
  }
  throw new DataError("Jupiter rate limit: try again in a minute", 503);
}
