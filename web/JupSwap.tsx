// Swap into the payout token without leaving the page: Jupiter Plugin, embedded, set to the exact amount missing.
// The swap is its own transaction in the payer's wallet, before the payout; the rate sheet and receipt don't change.
import { useEffect, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useWalletModal } from "@solana/wallet-adapter-react-ui";

const SCRIPT = "https://plugin.jup.ag/plugin-v1.js";
const TARGET = "jupiter-swap";

type Plugin = { init: (props: Record<string, unknown>) => void; syncProps?: (p: Record<string, unknown>) => void; close?: () => void };
declare global { interface Window { Jupiter?: Plugin } }

let loading: Promise<void> | null = null;
function loadPlugin(): Promise<void> {
  if (window.Jupiter) return Promise.resolve();
  if (!loading) {
    loading = new Promise((ok, fail) => {
      const s = document.createElement("script");
      s.src = SCRIPT;
      s.async = true;
      s.setAttribute("data-preload", "");
      s.onload = () => ok();
      s.onerror = () => { loading = null; s.remove(); fail(new Error("Jupiter's swap couldn't load. Check your connection, or swap on jup.ag.")); };
      document.head.appendChild(s);
    });
  }
  return loading;
}

export interface SwapNeed {
  /** The token to end up with. */
  outputMint: string;
  outputSymbol: string;
  /** What to pay with, by default. */
  inputMint: string;
  inputSymbol: string;
  /** Amount of the output token missing, as a decimal string (a little above the shortfall). */
  amount: string;
  /** Suggested amount to sell, in the input token's raw units, when it can be estimated from the sheet. */
  inputUnits?: string;
  /** The same, for display. */
  inputUi?: string;
}

export function SwapIn({ need, onSwapped }: { need: SwapNeed; onSwapped: () => void }) {
  const wallet = useWallet();
  const { setVisible } = useWalletModal();
  const [error, setError] = useState<string | null>(null);
  const [txid, setTxid] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setError(null);
    loadPlugin().then(() => {
      if (!live || !window.Jupiter) return;
      window.Jupiter.init({
        displayMode: "integrated",
        integratedTargetId: TARGET,
        enableWalletPassthrough: true,
        passthroughWalletContextState: wallet,
        onRequestConnectWallet: () => setVisible(true),
        containerStyles: { height: "560px", borderRadius: "6px", overflow: "hidden" },
        formProps: {
          // The plugin takes the amount to sell, in raw units of the input token.
          ...(need.inputUnits ? { initialAmount: need.inputUnits } : {}),
          initialInputMint: need.inputMint,
          initialOutputMint: need.outputMint,
          fixedMint: need.outputMint,
        },
        onSuccess: ({ txid }: { txid: string }) => { setTxid(txid); onSwapped(); },
      });
    }).catch((e) => live && setError((e as Error).message));
    return () => { live = false; try { window.Jupiter?.close?.(); } catch { /* already gone */ } };
    // Re-open only when what to buy changes; the wallet is kept in sync below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [need.outputMint, need.inputMint, need.amount, need.inputUnits]);

  useEffect(() => {
    try { window.Jupiter?.syncProps?.({ passthroughWalletContextState: wallet }); } catch { /* not loaded yet */ }
  }, [wallet.connected, wallet.publicKey, wallet]);

  return (
    <div className="swap-in">
      <p className="hint">You're short about <b className="mono">{need.amount} {need.outputSymbol}</b>.{need.inputUi ? <> About <b className="mono">{need.inputUi} {need.inputSymbol}</b> buys it, with 3% to spare for price moves; check what Jupiter shows you receive.</> : <> Swap {need.inputSymbol} or another token for it below.</>} This is a normal Jupiter swap in your wallet, before the payout: the rate sheet and receipt don't change.</p>
      {error ? <div className="msg err" role="alert"><p style={{ margin: 0 }}>{error} <a href={`https://jup.ag/swap/${need.inputMint}-${need.outputMint}`} target="_blank" rel="noreferrer">Open jup.ag</a></p></div>
        : <div id={TARGET} className="swap-box" aria-label={`Swap into ${need.outputSymbol} with Jupiter`} />}
      {txid && <p className="good" role="status">Swapped. <a href={`https://solscan.io/tx/${txid}`} target="_blank" rel="noreferrer">View on Solscan</a>. Checking your balance again…</p>}
      <p className="hint">Swap by <a href="https://jup.ag" target="_blank" rel="noreferrer">Jupiter</a>, embedded with Jupiter Plugin. Aequum adds no fee.</p>
    </div>
  );
}
