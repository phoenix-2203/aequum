import { useEffect, useMemo, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";
import { PublicKey, type VersionedTransaction } from "@solana/web3.js";
import { getAccountLenForMint, getAssociatedTokenAddressSync, getMint } from "@solana/spl-token";
import bs58 from "bs58";
import { centsToUsd, unitsToUi } from "../src/core/decimal";
import { ruleLabel, short, USDC_MINT, type Rule } from "../src/core/sheet";
import { costOf, hasMemo, neverForwarded, planTransactions, PRIORITY, tokenProgram, type Cost, type Planned, type PriorityLevel } from "../src/core/tx";
import { awakenCsv, plainCsv } from "../src/core/csv";
import { describe } from "../src/core/vesting";
import { CURRENCIES, formatMoney, isCurrency, sumAmounts, type CurrencyCode } from "../src/core/fiat";
import { buildSheet, parseRecipients, parseRecipientsCsv, type BuildResult } from "./api";
import { navigate } from "./App";
import { Icon, download } from "./ui";
import { SwapIn, type SwapNeed } from "./JupSwap";

const SOL_MINT = "So11111111111111111111111111111111111111112";
/** Shortfall plus 0.5% and one unit, so a swap that lands a hair short still covers the payout. */
const withMargin = (units: bigint) => units + units / 200n + 1n;

const SHEET_TTL_SEC = 120;
/** A batch that partly failed can be finished from the same sheet until then: receipts check payment within 10 minutes. */
const RESUME_TTL_SEC = 540;
const SAVED = "aequum-last-payout";
/** Payer used for previews priced without a wallet. A preview sheet can never be paid. */
const PREVIEW_PAYER = "11111111111111111111111111111111";

const PRESETS = [
  { label: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { label: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { label: "WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { label: "AGENC", mint: "5yC9BM8KUsJTPbWPLfA2N8qH1s9V8DQ3Vcw1G6Jdpump" },
  { label: "PENGUIN", mint: "8Jx8AAHj86wbQgUTjGuj6GTTL5Ps3cqxKRTvpaJApump" },
];

/**
 * A payout transaction's state. "sent" means it may still land; it becomes "expired" only once the chain is past
 * its blockhash's last valid height, so it can no longer land and its lines are safe to pay again.
 */
type Sent = { first: number; last: number; signature: string; status: "sent" | "confirmed" | "failed" | "expired"; error?: string; /** ms */ at?: number };
type PaidState = { lines: number; unpaid: number[]; twice: number[]; complete: boolean };

const sol = (lamports: bigint) => Number(unitsToUi(lamports, 9)).toLocaleString("en-US", { maximumFractionDigits: 6 });

function restore(): { result: BuildResult; sent: Sent[]; recipients: string } | null {
  try {
    const v = JSON.parse(localStorage.getItem(SAVED) ?? "null");
    if (v && Date.now() - Date.parse(v.result.sheet.createdAt) < 3_600_000) return v;
  } catch { /* storage blocked or old data */ }
  return null;
}

const usd = (cents: string | bigint) => `$${Number(centsToUsd(BigInt(cents))).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const big = (units: bigint, decimals: number) => Number(unitsToUi(units, decimals)).toLocaleString("en-US", { maximumFractionDigits: 6 });

export function Pay() {
  const { publicKey, signAllTransactions, signTransaction, wallet } = useWallet();
  const { setVisible } = useWalletModal();
  const { connection } = useConnection();

  const qs = new URLSearchParams(location.search);
  const preset = PRESETS.find((p) => p.label === (qs.get("token") ?? "").toUpperCase());
  const [mint, setMint] = useState(preset?.mint ?? PRESETS[0].mint);
  // The home calculator prices at spot; a link from it opens with the same rule so the numbers match.
  const [ruleKey, setRuleKey] = useState<"spot" | "7" | "30">(() => (["spot", "7", "30"].includes(qs.get("rule") ?? "") ? (qs.get("rule") as "spot" | "7" | "30") : "7"));
  const [currency, setCurrency] = useState<CurrencyCode | "usd">(() => { const c = (qs.get("currency") ?? "").toLowerCase(); return isCurrency(c) ? c : "usd"; });
  const fromCalc = Number(qs.get("usd")) > 0 ? Number(qs.get("usd")) : null;
  const saved = useMemo(restore, []);
  const [recipients, setRecipients] = useState(saved?.recipients ?? "");
  const [split, setSplit] = useState(true);
  const [vest, setVest] = useState(false);
  const [cliffDays, setCliffDays] = useState(30);
  const [durationDays, setDurationDays] = useState(180);
  const [frequencyDays, setFrequencyDays] = useState(30);
  const [limitPct, setLimitPct] = useState("2");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BuildResult | null>(saved?.result ?? null);
  const [shortfalls, setShortfalls] = useState<string[]>([]);
  const [swapNeed, setSwapNeed] = useState<SwapNeed | null>(null);
  const [swapOpen, setSwapOpen] = useState(false);
  const [sent, setSent] = useState<Sent[]>(saved?.sent ?? []);
  const [now, setNow] = useState(Date.now());
  const [priority, setPriority] = useState<PriorityLevel>("normal");
  const [cost, setCost] = useState<Cost | null>(null);
  const [paidGuard, setPaidGuard] = useState<string[]>([]);

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  // Keep the last payout across a reload, so a half-paid batch is never forgotten.
  useEffect(() => {
    try { if (result && sent.length) localStorage.setItem(SAVED, JSON.stringify({ result, sent, recipients })); } catch { /* storage blocked */ }
  }, [result, sent]);

  const parsed = useMemo(() => parseRecipients(recipients), [recipients]);
  /** Labels typed after "#" or uploaded: shown and exported, never sent to the server or hashed. */
  const labels = useMemo(() => Object.fromEntries(parsed.lines.filter((l) => l.label).map((l) => [l.recipient, l.label!])), [parsed]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ symbol: string; name: string; mint: string; rank: number | null }[] | null>(null);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setHits(null); setSearchErr(null); return; }
    const t = setTimeout(() => {
      fetch(`/api/tokens?q=${encodeURIComponent(q)}`).then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error ?? `search failed (${r.status})`);
        setHits(j.tokens); setSearchErr(null);
      }).catch((e) => { setHits(null); setSearchErr((e as Error).message); });
    }, 350);
    return () => clearTimeout(t);
  }, [query]);
  const [fileNote, setFileNote] = useState<{ ok: string; errors: string[] } | null>(null);

  async function upload(file: File | undefined) {
    if (!file) return;
    if (file.size > 1_000_000) return setFileNote({ ok: "", errors: ["That file is over 1 MB. A batch holds at most 50 recipients."] });
    const r = parseRecipientsCsv(await file.text());
    if (r.count) setRecipients(r.text);
    setFileNote({ ok: r.count ? `Read ${r.count} recipient${r.count > 1 ? "s" : ""} from ${file.name}.` : "", errors: r.count || r.errors.length ? r.errors : [`No recipients found in ${file.name}.`] });
  }
  const rule: Rule = ruleKey === "spot" ? { kind: "spot" } : { kind: "avg", days: Number(ruleKey) as 7 | 30 };
  const age = result ? Math.floor((now - Date.parse(result.sheet.createdAt)) / 1000) : 0;
  const expired = result ? age > SHEET_TTL_SEC : false;
  const pending = sent.some((t) => t.status === "sent");
  const confirmedLines = new Set(sent.filter((t) => t.status === "confirmed").flatMap((t) => Array.from({ length: t.last - t.first + 1 }, (_, k) => t.first + k)));
  /** Some line was in a transaction that failed or expired and no confirmed transaction has paid it since. */
  const unfinished = !pending && sent.some((t) => (t.status === "failed" || t.status === "expired")
    && Array.from({ length: t.last - t.first + 1 }, (_, k) => t.first + k).some((n) => !confirmedLines.has(n)));
  /** Recipients whose lines a confirmed transaction of the current sheet has paid. */
  const paidRecipients = result ? sent.filter((t) => t.status === "confirmed")
    .flatMap((t) => result.sheet.lines.slice(t.first - 1, t.last).map((l) => l.recipient)) : [];

  async function price() {
    setError(null); setPaidGuard([]);
    if (parsed.errors.length) return setError(parsed.errors[0]);
    // A new sheet pays every line on it. Never let it include people the current sheet has already paid.
    const again = parsed.lines.filter((l) => paidRecipients.includes(l.recipient)).map((l) => l.recipient);
    if (again.length) {
      setPaidGuard(again);
      return setError(`${again.length} recipient${again.length > 1 ? "s were" : " was"} already paid by sheet ${result!.hash.slice(0, 8).toUpperCase()}. Remove ${again.length > 1 ? "them" : "it"} before pricing again, or they will be paid twice.`);
    }
    setResult(null); setSent([]); setShortfalls([]); setCost(null); setSwapNeed(null); setSwapOpen(false);
    try { localStorage.removeItem(SAVED); } catch { /* storage blocked */ }
    if (!parsed.lines.length) return setError("Add at least one recipient: a wallet address and an amount per line.");
    const limit = Math.round(Number(limitPct) * 100);
    setBusy("Pricing with CoinGecko and quoting exits on Jupiter…");
    try {
      // Without a wallet, price a preview with a placeholder payer: pricing signs nothing and needs no wallet.
      const r = await buildSheet({ payer: publicKey ? publicKey.toBase58() : PREVIEW_PAYER, mint: mint.trim(), rule, exitLimitBps: limit, split, lines: parsed.lines.map(({ recipient, usd }) => (currency === "usd" ? { recipient, usd } : { recipient, amount: usd })), ...(currency === "usd" ? {} : { currency }), vesting: vest ? { cliffDays, durationDays, frequencyDays } : null });
      setResult(r);
      if (publicKey) setShortfalls(await checkBalances(r, priority));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  /** Rent and fees for paying `only` (or every line) of a sheet, from the chain. */
  async function estimate(r: BuildResult, level: PriorityLevel, only?: Set<number>): Promise<{ cost: Cost; plan: Planned[] }> {
    const s = r.sheet;
    const prog = tokenProgram(s);
    const plan = planTransactions(s, r.hash, PublicKey.default.toBase58(), { only, priorityMicroLamports: PRIORITY[level] });
    const atas: PublicKey[] = [];
    s.lines.forEach((l, i) => {
      if (only && !only.has(i + 1)) return;
      const to = new PublicKey(l.recipient);
      if (BigInt(l.sendUnits) > 0n && !s.vesting) atas.push(getAssociatedTokenAddressSync(new PublicKey(s.token.mint), to, true, prog));
      if (BigInt(l.usdcUnits) > 0n) atas.push(getAssociatedTokenAddressSync(new PublicKey(USDC_MINT), to, true));
    });
    const infos = atas.length ? await connection.getMultipleAccountsInfo(atas) : [];
    // A Token-2022 account is bigger when the mint has extensions; ask the mint how big.
    const tokenLen = s.token.program === "token-2022" ? getAccountLenForMint(await getMint(connection, new PublicKey(s.token.mint), "confirmed", prog)) : 165;
    const rent = async (len: number) => BigInt(await connection.getMinimumBalanceForRentExemption(len));
    const [ataRent, escrowAccount, splAta] = await Promise.all([rent(Math.max(tokenLen, 165)), rent(296), rent(165)]);
    return { plan, cost: costOf(plan, { ataRent, missingAtas: infos.filter((i) => !i).length, escrowRent: escrowAccount + splAta }) };
  }

  async function checkBalances(r: BuildResult, level: PriorityLevel, only?: Set<number>): Promise<string[]> {
    const s = r.sheet;
    const payer = new PublicKey(s.payer);
    const prog = tokenProgram(s);
    const out: string[] = [];
    let needSwap: SwapNeed | null = null;
    const lines = s.lines.filter((_, i) => !only || only.has(i + 1));
    const need = (k: "sendUnits" | "usdcUnits") => lines.reduce((a, l) => a + BigInt(l[k]), 0n);
    // Payouts send from the payer's main (associated) token account. A frozen account can't send at all.
    const bal = async (mintAddr: string, p?: PublicKey) => {
      const a = getAssociatedTokenAddressSync(new PublicKey(mintAddr), payer, false, p);
      const info = await connection.getParsedAccountInfo(a);
      const parsed = (info.value?.data as { parsed?: { info?: { state?: string; tokenAmount?: { amount: string } } } } | undefined)?.parsed?.info;
      if (parsed?.state === "frozen") {
        out.push(`Your ${mintAddr === USDC_MINT ? "USDC" : s.token.symbol} account is frozen by the token's issuer, so it can't send. Pay from another wallet${mintAddr === USDC_MINT ? " or turn off the USDC split" : ""}.`);
        return null;
      }
      return BigInt(parsed?.tokenAmount?.amount ?? "0");
    };
    try {
      if (need("sendUnits") > 0n) {
        const haveToken = await bal(s.token.mint, prog);
        if (haveToken !== null && haveToken < need("sendUnits")) {
          out.push(`You hold ${big(haveToken, s.token.decimals)} ${s.token.symbol}; this batch sends ${big(need("sendUnits"), s.token.decimals)}.`);
          const short = withMargin(need("sendUnits") - haveToken);
          // USDC that buys it, from the pool's own price in the sheet (or spot), plus 3% for price moves.
          const atPool = s.poolRef ? (short * BigInt(s.poolRef.outUsdcUnits)) / BigInt(s.poolRef.inUnits) : (short * BigInt(Math.round(Number(s.spot.usd) * 1e9))) / 10n ** BigInt(s.token.decimals) / 1000n;
          const usdcIn = atPool + atPool * 3n / 100n + 1n;
          needSwap = { outputMint: s.token.mint, outputSymbol: s.token.symbol, inputMint: USDC_MINT, inputSymbol: "USDC", amount: big(short, s.token.decimals), inputUnits: usdcIn.toString(), inputUi: big(usdcIn, 6) };
        }
      }
      if (need("usdcUnits") > 0n) {
        const haveUsdc = await bal(USDC_MINT);
        if (haveUsdc !== null && haveUsdc < need("usdcUnits")) {
          if (!needSwap) needSwap = { outputMint: USDC_MINT, outputSymbol: "USDC", inputMint: SOL_MINT, inputSymbol: "SOL", amount: big(withMargin(need("usdcUnits") - haveUsdc), 6) };
          out.push(`You hold ${big(haveUsdc, 6)} USDC; this batch sends ${big(need("usdcUnits"), 6)}. Turn off the USDC split or add USDC.`);
        }
      }
      const { cost: c } = await estimate(r, level, only);
      setCost(c);
      const lamports = BigInt(await connection.getBalance(payer));
      if (lamports < c.total) out.push(`You have ${sol(lamports)} SOL; this batch needs about ${sol(c.total)} SOL for fees and rent (see below).`);
    } catch (e) {
      console.error(e);
      out.push(`Couldn't read your balances (${(e as Error)?.message || String(e)}). Try again in a moment.`);
    }
    setSwapNeed(needSwap);
    if (!needSwap) setSwapOpen(false);
    return out;
  }

  // After a reload, settle transactions that were still pending. A blockhash lives about 60-90 seconds, so one
  // sent more than 3 minutes ago that the chain doesn't know can no longer land.
  useEffect(() => {
    const open = sent.filter((t) => t.status === "sent");
    if (!open.length) return;
    connection.getSignatureStatuses(open.map((t) => t.signature), { searchTransactionHistory: true }).then((st) => {
      setSent((prev) => prev.map((t) => {
        const i = open.findIndex((o) => o.signature === t.signature);
        if (i < 0) return t;
        const v = st.value[i];
        if (v?.err) return { ...t, status: "failed", error: JSON.stringify(v.err) };
        if (v?.confirmationStatus === "confirmed" || v?.confirmationStatus === "finalized") return { ...t, status: "confirmed", error: undefined };
        if (!v && Date.now() - (t.at ?? 0) > 180_000) return { ...t, status: "expired", error: "not on chain, and too old to land" };
        return t;
      }));
    }).catch(() => { /* try again on the next visit */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (result && publicKey && result.sheet.payer === publicKey.toBase58() && !busy) checkBalances(result, priority).then(setShortfalls);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priority, publicKey]);

  /** Sign with one approval when the wallet can; otherwise one approval per transaction. */
  async function signAll(txs: VersionedTransaction[]): Promise<VersionedTransaction[]> {
    if (signAllTransactions) return signAllTransactions(txs);
    if (signTransaction) {
      const out: VersionedTransaction[] = [];
      for (let k = 0; k < txs.length; k++) {
        setBusy(`${wallet?.adapter.name ?? "Your wallet"} signs one transaction at a time: approve ${k + 1} of ${txs.length}…`);
        out.push(await signTransaction(txs[k]));
      }
      return out;
    }
    throw new Error(`${wallet?.adapter.name ?? "This wallet"} can't sign transactions for this site. Try a wallet that supports Wallet Standard signing, such as Phantom, Solflare or Backpack.`);
  }

  /** Sign, send and follow `only` (or all) lines of the current sheet. Appends to the transaction list. */
  async function sendLines(r: BuildResult, only?: Set<number>) {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    const plan = planTransactions(r.sheet, r.hash, blockhash, { only, priorityMicroLamports: PRIORITY[priority] });
    if (!plan.length) return;
    setBusy(`Approve ${plan.length} transaction${plan.length > 1 ? "s" : ""} in your wallet…`);
    const signed = await signAll(plan.map((p) => p.tx));
    // A wallet may add its own instructions; that's fine, but the receipt needs the memo exactly as planned.
    const lost = plan.filter((p, k) => !hasMemo(signed[k], p.memo));
    if (lost.length) throw new Error("Your wallet changed the transactions and removed the receipt memo, so nothing was sent. Try another wallet.");
    // Vesting escrows are named by fresh keys that co-sign after the wallet, over the message the wallet signed.
    signed.forEach((t, k) => { if (plan[k].signers.length) t.sign(plan[k].signers); });
    const mine: Sent[] = plan.map((p, k) => ({ first: p.first, last: p.last, signature: bs58.encode(signed[k].signatures[0]), status: "sent", at: Date.now() }));
    const shown = () => setSent((prev) => [...prev.filter((x) => !mine.some((m) => m.signature === x.signature)), ...mine.map((m) => ({ ...m }))]);
    for (let k = 0; k < signed.length; k++) {
      setBusy(`Sending ${k + 1} of ${signed.length}…`);
      try {
        await connection.sendRawTransaction(signed[k].serialize(), { maxRetries: 5 });
      } catch (e) {
        // Refused in preflight: it never left. Otherwise it may still land, so keep watching it until it expires.
        if (neverForwarded(e)) Object.assign(mine[k], { status: "failed", error: (e as Error).message.replace(/^Simulation failed\.\s*Message:\s*/, "").replace(/\s*Catch the `SendTransactionError`.*$/s, "").slice(0, 200) });
        else mine[k].error = `send reported: ${(e as Error).message.slice(0, 120)}; watching the chain`;
      }
      shown();
    }
    setBusy("Waiting for confirmation…");
    for (let tries = 0; tries < 120 && mine.some((m) => m.status === "sent"); tries++) {
      await new Promise((res) => setTimeout(res, 2000));
      const open = mine.filter((m) => m.status === "sent");
      try {
        const [st, height] = await Promise.all([connection.getSignatureStatuses(open.map((m) => m.signature)), connection.getBlockHeight("confirmed")]);
        st.value.forEach((v, i) => {
          if (v?.err) Object.assign(open[i], { status: "failed", error: JSON.stringify(v.err) });
          else if (v?.confirmationStatus === "confirmed" || v?.confirmationStatus === "finalized") Object.assign(open[i], { status: "confirmed", error: undefined });
          else if (!v && height > lastValidBlockHeight) Object.assign(open[i], { status: "expired", error: "its blockhash expired before it landed; it can no longer land" });
        });
      } catch { /* RPC hiccup: try again next round */ }
      shown();
    }
  }

  async function pay() {
    if (!result || !publicKey) return;
    setError(null);
    if (expired) return setError("The quotes are over two minutes old. Price it again so the payout uses fresh numbers.");
    try {
      setBusy("Checking balances…");
      const sf = await checkBalances(result, priority);
      setShortfalls(sf);
      if (sf.length) return;
      await sendLines(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  /** Pay the lines of this sheet that the chain says are unpaid. Never re-sends a line that has arrived. */
  async function resume() {
    if (!result || !publicKey) return;
    setError(null);
    try {
      setBusy("Checking on chain which lines are already paid…");
      const res = await fetch(`/api/paid/${result.hash}`);
      const st = (await res.json()) as PaidState & { error?: string };
      if (!res.ok) throw new Error(st.error ?? `server returned ${res.status}`);
      if (!st.complete) throw new Error("Your wallet has too many recent transactions to be sure which lines were paid. Check the receipts before paying anyone again.");
      if (!st.unpaid.length) { setSent((prev) => prev.map((t) => (t.status === "expired" || t.status === "failed" ? { ...t, error: "its lines were paid by another transaction" } : t))); return setError("Every line of this sheet is already paid on chain. Nothing to send."); }
      if (age > RESUME_TTL_SEC) {
        const open = new Set(st.unpaid);
        setPaidGuard(result.sheet.lines.filter((_, i) => !open.has(i + 1)).map((l) => l.recipient));
        document.getElementById("recips")?.scrollIntoView({ block: "center" });
        return setError(`This sheet is over ${Math.floor(RESUME_TTL_SEC / 60)} minutes old and receipts check payment within 10 minutes of pricing. Keep only the ${st.unpaid.length} unpaid recipient${st.unpaid.length > 1 ? "s" : ""} and price them again.`);
      }
      const only = new Set(st.unpaid);
      setBusy("Checking balances…");
      const sf = await checkBalances(result, priority, only);
      setShortfalls(sf);
      if (sf.length) return;
      await sendLines(result, only);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  /** Remove the recipients in `paidGuard` (already paid) from the list, leaving everything else as typed. */
  function dropPaid() {
    const paid = new Set(paidGuard);
    setRecipients(recipients.split(/\r?\n/).filter((line) => !paid.has(line.trim().split(/[\s,;]+/)[0])).join("\n"));
    setPaidGuard([]); setError(null);
  }

  const s = result?.sheet;
  return (
    <div className="wrap">
      <div className="page-head">
        <span className="eyebrow">Price a payout</span>
        <h1>Pay what you promised.</h1>
        <p>Choose a token and a price rule, paste who you owe in dollars or another currency, and see the rate, the real exit and the split before you sign anything. Pricing signs nothing.</p>
      </div>

      <section className="card panel" style={{ padding: undefined }}>
        <h2><span className="step-n">1</span> The payout</h2>
        <label className="field" htmlFor="mint">Token you pay in</label>
        <div className="row">
          {PRESETS.map((p) => (
            <button key={p.mint} className={`chip ${mint === p.mint ? "on" : ""}`} onClick={() => setMint(p.mint)}>{p.label}</button>
          ))}
        </div>
        <input className="input" style={{ marginTop: 10 }} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or symbol, e.g. bonk" aria-label="Search tokens by name or symbol" />
        {searchErr && <p className="msg err" role="alert">{searchErr}</p>}
        {hits && (
          <ul className="hits" aria-label="Matching tokens">
            {hits.length === 0 && <li className="muted">No Solana token on CoinGecko matches "{query.trim()}".</li>}
            {hits.map((h) => (
              <li key={h.mint}>
                <button onClick={() => { setMint(h.mint); setQuery(""); setHits(null); }}>
                  <b>{h.symbol}</b> <span>{h.name}</span> <small className="mono">{h.rank ? `#${h.rank} · ` : ""}{short(h.mint)}</small>
                </button>
              </li>
            ))}
          </ul>
        )}
        <input id="mint" className="input mono" style={{ marginTop: 10 }} value={mint} onChange={(e) => setMint(e.target.value)} spellCheck={false} aria-label="Token mint address" />
        <p className="hint">Any Solana token CoinGecko prices: pick one above, search by name, or paste its mint address. Search results can include lookalikes: check the mint and rank. Pricing refuses a coin that doesn't list exactly this mint.</p>

        <label className="field">Price rule</label>
        <div className="row" role="group" aria-label="Price rule">
          {([["spot", "Spot now"], ["7", "7-day average"], ["30", "30-day average"]] as const).map(([k, t]) => (
            <button key={k} className={`chip ${ruleKey === k ? "on" : ""}`} onClick={() => setRuleKey(k)}>{t}</button>
          ))}
        </div>
        <p className="hint">Averages use whole UTC days that have already closed, so nobody can pick a lucky hour.</p>

        <label className="field" htmlFor="currency">Promised in</label>
        <div className="row" role="group" aria-label="Currency the payout is promised in">
          {(["usd", "ngn", "eur", "gbp"] as const).map((c) => (
            <button key={c} className={`chip ${currency === c ? "on" : ""}`} onClick={() => setCurrency(c)}>{c.toUpperCase()}</button>
          ))}
          <select id="currency" className="input select" value={currency} onChange={(e) => setCurrency(e.target.value as CurrencyCode | "usd")} aria-label="Other currencies">
            <option value="usd">US dollar</option>
            {(Object.keys(CURRENCIES) as CurrencyCode[]).map((c) => <option key={c} value={c}>{CURRENCIES[c].name} ({c.toUpperCase()})</option>)}
          </select>
        </div>
        {currency !== "usd" && <p className="hint">Promise each person an amount in {CURRENCIES[currency].name} ({currency.toUpperCase()}). Aequum turns it into dollars at CoinGecko's price of USDC in {currency.toUpperCase()}, rounded up for each line, and keeps the rate in the sheet so the receipt can check it.</p>}

        <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <label className="field" htmlFor="recips">Recipients: one per line, wallet address then amount in {currency.toUpperCase()}</label>
          <label className="btn btn-ghost btn-sm upload">
            <input type="file" accept=".csv,.tsv,.txt,text/csv" className="sr-only" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} />
            Upload CSV
          </label>
        </div>
        <textarea id="recips" className="input" rows={5} value={recipients} onChange={(e) => setRecipients(e.target.value)}
          placeholder={`7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU, ${fromCalc ?? 500}\n9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM, 1200`} spellCheck={false} />
        {fromCalc && !recipients && <p className="hint">From the calculator: ${fromCalc.toLocaleString()} in {PRESETS.find((p) => p.mint === mint)?.label ?? "your token"}. Add the wallet you owe it to.</p>}
        <p className="hint">Add <span className="mono"># a note</span> after an amount to label a line; labels stay in your browser and go into your CSV, never into the public sheet. A CSV file needs columns address, amount and an optional label.</p>
        {fileNote && (fileNote.ok || fileNote.errors.length > 0) && <div className={`msg ${fileNote.errors.length ? "warn" : ""}`} role="status">
          {fileNote.ok && <p style={{ margin: 0 }}>{fileNote.ok}{fileNote.errors.length ? ` ${fileNote.errors.length} row${fileNote.errors.length > 1 ? "s were" : " was"} skipped:` : ""}</p>}
          {fileNote.errors.length > 0 && <ul>{fileNote.errors.slice(0, 8).map((e, i) => <li key={i}>{e}</li>)}{fileNote.errors.length > 8 && <li>and {fileNote.errors.length - 8} more</li>}</ul>}
        </div>}
        {parsed.errors.length > 0 && <div className="msg err" role="alert"><ul>{parsed.errors.slice(0, 5).map((e, i) => <li key={i}>{e}</li>)}{parsed.errors.length > 5 && <li>and {parsed.errors.length - 5} more</li>}</ul></div>}

        <div className="checkline">
          <input id="split" type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />
          <label htmlFor="split">Pay in USDC whatever would cost more than</label>
          <input className="input small mono" value={limitPct} onChange={(e) => setLimitPct(e.target.value)} aria-label="Loss limit in percent" />
          <span>% to sell</span>
        </div>

        <div className="checkline">
          <input id="vest" type="checkbox" checked={vest} onChange={(e) => setVest(e.target.checked)} />
          <label htmlFor="vest">Vest the token part in <a href="https://lock.jup.ag" target="_blank" rel="noreferrer">Jupiter Lock</a> instead of sending it now</label>
        </div>
        {vest && (
          <div className="vest-opts">
            <label>Cliff
              <select className="input" value={cliffDays} onChange={(e) => setCliffDays(Number(e.target.value))}>
                <option value={0}>None</option><option value={30}>30 days</option><option value={90}>90 days</option><option value={180}>180 days</option>
              </select>
            </label>
            <label>Then unlock over
              <select className="input" value={durationDays} onChange={(e) => setDurationDays(Number(e.target.value))}>
                <option value={30}>30 days</option><option value={90}>90 days</option><option value={180}>180 days</option><option value={365}>365 days</option>
              </select>
            </label>
            <label>Unlocks
              <select className="input" value={frequencyDays} onChange={(e) => setFrequencyDays(Number(e.target.value))}>
                <option value={30}>Every 30 days</option><option value={1}>Daily</option>
              </select>
            </label>
            <p className="hint" style={{ gridColumn: "1 / -1" }}>Each recipient gets an escrow they claim from as it unlocks. Nobody, including you, can cancel it or redirect it. Jupiter Lock charges no fee; the escrow costs about 0.002 SOL of rent per recipient. USDC parts are still paid at once.</p>
          </div>
        )}

        <div className="row" style={{ marginTop: 22 }}>
          <button className="btn btn-primary" disabled={!!busy} onClick={price}>Price it <Icon name="arrow" size={18} /></button>
          <span className="hint" style={{ margin: 0 }}>Takes about 10 seconds. Signs nothing{publicKey ? "" : ", and needs no wallet"}.</span>
        </div>
        <div aria-live="polite" role="status">{busy && !result && <p className="busy">{busy}</p>}</div>
        {error && (!result || paidGuard.length > 0) && <div className="msg err" role="alert"><p style={{ margin: 0 }}>{error}</p>
          {paidGuard.length > 0 && <button className="btn btn-ghost btn-sm" style={{ marginTop: 10 }} onClick={dropPaid}>Remove the {paidGuard.length} paid recipient{paidGuard.length > 1 ? "s" : ""} from the list</button>}</div>}
      </section>

      {result && s && (
        <section className="card panel">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h2><span className="step-n">2</span> The rate sheet <span className="tag mono">No. {result.hash.slice(0, 8).toUpperCase()}</span></h2>
            <span className={`pill ${expired ? "bad" : ""} mono`}>{expired ? "Quotes expired: price it again" : `Quotes valid ${SHEET_TTL_SEC - age}s`}</span>
          </div>
          <div className={`kpis ${s.fiat ? "five" : ""}`}>
            <div className="kpi"><span>Rate</span><b>${s.rateUsd}</b><small>per {s.token.symbol}, {ruleLabel(s.rule)}</small></div>
            <div className="kpi"><span>Spot now</span><b>${s.spot.usd}</b><small className={Math.abs(s.spotGapBps) > 1000 ? "bad" : ""}>{s.spotGapBps >= 0 ? "+" : ""}{pct(s.spotGapBps)} vs rate</small></div>
            <div className="kpi"><span>Window</span><b>{s.rule.kind === "spot" ? "Now" : `${day(s.window.from)} – ${day(s.window.to - 1)}`}</b><small>{s.series.points.length} CoinGecko prices</small></div>
            {s.fiat && <div className="kpi"><span>Exchange rate</span><b>{Number(s.fiat.perUsd).toLocaleString("en-US", { maximumFractionDigits: 4 })}</b><small>{s.fiat.code.toUpperCase()} per USD, CoinGecko</small></div>}
            <div className="kpi"><span>Sheet hash</span><b>{result.hash.slice(0, 12)}…</b><small>written on chain in the memo</small></div>
          </div>
          {s.alternatives && (() => {
            const total = Number(BigInt(s.totals.usdCents)) / 100;
            const tok = (rate: string) => (total / Number(rate)).toLocaleString("en-US", { maximumFractionDigits: 2 });
            const used = s.rule.kind === "spot" ? "spot" : s.rule.days === 7 ? "avg7" : "avg30";
            const rows: [keyof NonNullable<typeof s.alternatives>, string][] = [["spot", "Spot"], ["avg7", "7-day average"], ["avg30", "30-day average"]];
            return <p className="alts">Other rules today, for this ${total.toLocaleString()} payout: {rows.map(([k, label], i) => <span key={k} className={k === used ? "on" : ""}>{i > 0 ? " · " : ""}{label} <b className="mono">{tok(s.alternatives![k])} {s.token.symbol}</b></span>)}. The comparison is kept in the sheet and shown on every receipt, so anyone can see which rule you picked (for information: only the rule you use is checked).</p>;
          })()}
          {s.vesting && <p className="msg warn"><b>Vesting:</b> the {s.token.symbol} part of every line is locked in Jupiter Lock, {describe(s.vesting)}, starting {new Date(s.vesting.start * 1000).toUTCString().slice(5, 16)}. The schedule is part of the sheet's hash.</p>}

          <div className="ladder">
            <h3>What selling the token costs, by size</h3>
            {result.ladder.map((r) => {
              const v = Number(r.exitCostPct);
              const over = v * 100 > s.exitLimitBps;
              return (
                <div key={r.usd} className="rung">
                  <span className="mono">${Number(r.usd).toLocaleString()}</span>
                  <div className="bar"><i style={{ width: `${Math.min(100, (v / Math.max(s.exitLimitBps / 100, 0.01)) * 50)}%` }} className={over ? "over" : ""} /></div>
                  <span className={`mono ${over ? "bad" : ""}`}>{v.toFixed(2)}%</span>
                </div>
              );
            })}
            {s.batchExit && <p className={`batch-exit ${s.batchExit.exitCostBps > s.exitLimitBps ? "bad" : ""}`}><b>If every recipient sells the same day:</b> the batch's {s.token.symbol} part, sold at once, loses <b className="mono">{pct(s.batchExit.exitCostBps)}</b>. Your limit is {pct(s.exitLimitBps)}, measured on the whole batch, because recipients sell into the same pool.</p>}
            <p className="hint">Live Jupiter quotes for selling into USDC at sizes up to the whole batch, against today's spot price. The dashed line is your {pct(s.exitLimitBps)} limit. Prices: Data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>.</p>
          </div>

          {result.warnings.length > 0 && <div className="msg warn"><ul>{result.warnings.map((w, i) => <li key={i}>{w.message}</li>)}</ul></div>}

          <table className="tbl">
            <thead>
              <tr><th>Recipient</th><th>Promised</th><th>In {s.token.symbol}</th><th>In USDC</th><th>Exit cost</th><th>Worth if sold now</th></tr>
            </thead>
            <tbody>
              {s.lines.map((l, i) => {
                const soldNow = l.quote ? BigInt(l.quote.outUsdcUnits) / 10_000n + BigInt(l.usdcCents) : BigInt(l.usdcCents);
                return (
                  <tr key={l.recipient}>
                    <td className="mono">{short(l.recipient)}{labels[l.recipient] && <small className="label-note">{labels[l.recipient]}</small>}</td>
                    <td className="mono">{s.fiat ? <>{formatMoney(s.fiat.amounts[i], s.fiat.code)}<small> ({usd(l.usdCents)})</small></> : usd(l.usdCents)}</td>
                    <td className="mono">{BigInt(l.tokenUnits) > 0n ? <>{big(BigInt(l.tokenUnits), s.token.decimals)}<small> ({usd(l.tokenCents)})</small></> : "—"}</td>
                    <td className="mono">{BigInt(l.usdcCents) > 0n ? usd(l.usdcCents) : "—"}</td>
                    <td className={`mono ${l.quote && l.quote.exitCostBps > s.exitLimitBps ? "bad" : ""}`}>{l.quote ? pct(l.quote.exitCostBps) : "—"}</td>
                    <td className="mono">{usd(soldNow)}</td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr><td>Total</td><td className="mono">{s.fiat ? <>{formatMoney(sumAmounts(s.fiat.amounts), s.fiat.code)}<small> ({usd(s.totals.usdCents)})</small></> : usd(s.totals.usdCents)}</td><td className="mono">{big(BigInt(s.totals.tokenUnits), s.token.decimals)}</td><td className="mono">{BigInt(s.totals.usdcUnits) > 0n ? `$${big(BigInt(s.totals.usdcUnits), 6)}` : "—"}</td><td /><td /></tr>
            </tfoot>
          </table>
          {s.token.transferFee && <p className="hint">{s.token.symbol} charges a transfer fee; Aequum sends {big(BigInt(s.totals.sendUnits), s.token.decimals)} so recipients net the amounts above.</p>}
          <p className="hint">"Worth if sold now" is what the payout would fetch today, including any gap between spot and the rule's rate.</p>

          {publicKey && s.payer === publicKey.toBase58() && (
            <div className="fees">
              <div className="row" role="group" aria-label="Priority fee">
                <span className="field" style={{ margin: 0 }}>Priority fee</span>
                {(["normal", "fast", "turbo"] as const).map((k) => (
                  <button key={k} className={`chip ${priority === k ? "on" : ""}`} aria-pressed={priority === k} disabled={!!busy || pending} onClick={() => setPriority(k)}>
                    {k === "normal" ? "Normal" : k === "fast" ? "Fast" : "Turbo"}
                  </button>
                ))}
              </div>
              {cost && <p className="hint">Before signing: about <b className="mono">{sol(cost.total)} SOL</b> besides the payouts: {cost.txs} transaction{cost.txs > 1 ? "s" : ""}, network fees {sol(cost.baseFee)}, priority fee {sol(cost.priorityFee)}{cost.accountRent > 0n ? `, rent for new recipient token accounts ${sol(cost.accountRent)}` : ""}{cost.escrowRent > 0n ? `, rent for Jupiter Lock escrows ${sol(cost.escrowRent)}` : ""}. Use Fast or Turbo when the network is busy.</p>}
            </div>
          )}
          {shortfalls.length > 0 && <div className="msg err" role="alert"><ul>{shortfalls.map((m, i) => <li key={i}>{m}</li>)}</ul></div>}
          {swapNeed && publicKey && s.payer === publicKey.toBase58() && (
            <div className="swap-wrap">
              {!swapOpen
                ? <button className="btn btn-ghost" onClick={() => setSwapOpen(true)}>Swap into {swapNeed.outputSymbol} here, with Jupiter <Icon name="arrow" size={16} /></button>
                : <SwapIn need={swapNeed} onSwapped={() => setTimeout(() => { checkBalances(result, priority).then(setShortfalls); }, 3000)} />}
            </div>
          )}
          <div className="row" style={{ marginTop: 20 }}>
            {!publicKey ? (
              <button className="btn btn-primary" onClick={() => setVisible(true)}>Connect a wallet to pay <Icon name="arrow" size={18} /></button>
            ) : s.payer !== publicKey.toBase58() ? (
              <button className="btn btn-primary" disabled={!!busy} onClick={price}>Price again with your wallet <Icon name="arrow" size={18} /></button>
            ) : (
              <button className="btn btn-primary" disabled={!!busy || expired || sent.length > 0} onClick={pay}>
                Pay {s.lines.length} recipient{s.lines.length > 1 ? "s" : ""} <Icon name="arrow" size={18} />
              </button>
            )}
            <span className="hint" style={{ margin: 0 }}>{!publicKey || s.payer !== publicKey.toBase58() ? "This is a preview. The rate sheet names the payer, so paying needs a fresh sheet priced with your wallet." : signAllTransactions ? "One approval in your wallet. Aequum never holds your funds." : "Your wallet approves one transaction at a time. Aequum never holds your funds."}</span>
          </div>
          <div aria-live="polite" role="status">{busy && <p className="busy">{busy}</p>}</div>
          {error && !paidGuard.length && <p className="msg err" role="alert">{error}</p>}
        </section>
      )}

      {sent.length > 0 && (
        <section className="card panel">
          <h2><span className="step-n" style={{ background: "var(--good)", color: "var(--card)" }}>3</span> Paid</h2>
          <ul className="sent">
            {sent.map((t, i) => (
              <li key={i}>
                <b>Lines {t.first}–{t.last}</b>
                <span className={`pill ${t.status === "failed" || t.status === "expired" ? "bad" : t.status === "confirmed" ? "good" : ""}`}>{t.status === "sent" ? "pending" : t.status}</span>
                {t.error && <span className="bad">{t.error}</span>}
                {t.signature && t.status !== "failed" && t.status !== "expired" && <>
                  <a href={`https://solscan.io/tx/${t.signature}`} target="_blank" rel="noreferrer">Solscan ↗</a>
                  <a href={`/r/${t.signature}`} onClick={(e) => { e.preventDefault(); navigate(`/r/${t.signature}`); }}>Receipt</a>
                </>}
              </li>
            ))}
          </ul>
          {unfinished && result && publicKey && result.sheet.payer === publicKey.toBase58() && (
            <div className="msg warn">
              <p style={{ margin: "0 0 10px" }}>Some lines weren't paid. Aequum checks the chain for this sheet's memo and pays only the lines that haven't arrived, under the same sheet, so nobody is paid twice.</p>
              <button className="btn btn-primary btn-sm" disabled={!!busy} onClick={resume}>Pay the unpaid lines <Icon name="arrow" size={16} /></button>
            </div>
          )}
          {pending && <p className="hint">Pending transactions are followed until they land or their blockhash expires; only then can their lines be paid again.</p>}
          <p className="hint">Share each receipt link with its recipients. It recomputes the rate and the amounts from the chain and CoinGecko.</p>
          {result && sent.some((t) => t.status === "confirmed") && (() => {
            const paid = sent.filter((t) => t.status === "confirmed").map((t) => ({ ...t, blockTime: Math.floor(Date.now() / 1000) }));
            const base = `aequum-${result.sheet.token.symbol}-${result.hash.slice(0, 8)}`;
            return (
              <div className="export">
                <h3>Records for your books</h3>
                <div className="row">
                  <button className="btn btn-ghost btn-sm" onClick={() => download(`${base}.csv`, plainCsv(result.sheet, result.hash, paid, location.origin, labels))}><Icon name="receipt" size={16} /> Payout CSV</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => download(`${base}-awaken.csv`, awakenCsv(result.sheet, result.hash, paid, "payer"))}>CSV for Awaken Tax</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => download(`aequum-sheet-${result.hash}.json`, JSON.stringify(result.sheet, null, 2), "application/json")}>Rate sheet (JSON)</button>
                </div>
                <p className="hint">Every line with the dollar amount, the rate, the exact tokens and USDC sent and the transaction, ready for your accountant, payroll tool or tax software. Keep the rate sheet too: with it, anyone can check these payouts without this server (<span className="mono">npm run verify -- &lt;signature&gt; --sheet file.json</span>).</p>
              </div>
            );
          })()}
        </section>
      )}
    </div>
  );
}
