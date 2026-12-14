import { useEffect, useState } from "react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { Pay } from "./Pay";
import { ReceiptPage } from "./Receipt";
import { Mark, Ticker, useLive } from "./ui";

export function navigate(path: string) {
  history.pushState(null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
  scrollTo({ top: 0 });
}

export function App() {
  const [path, setPath] = useState(location.pathname);
  const live = useLive();
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  const receiptSig = /^\/r\/([1-9A-HJ-NP-Za-km-z]{64,90})$/.exec(path)?.[1];
  const onReceipt = path.startsWith("/r");

  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <div className="wrap top-in">
          <a className="brand" href="/" onClick={(e) => { e.preventDefault(); navigate("/"); }}>
            <Mark size={34} /> <span>Aequum</span>
          </a>
          <nav aria-label="Main">
            <a href="/" className={!onReceipt ? "on" : ""} onClick={(e) => { e.preventDefault(); navigate("/"); }}>Pay</a>
            <a href="/r" className={onReceipt ? "on" : ""} onClick={(e) => { e.preventDefault(); navigate("/r"); }}>Check a payout</a>
            <WalletMultiButton />
          </nav>
        </div>
        <div className="wrap"><Ticker live={live} /></div>
      </header>
      <main id="main" className="wrap">{onReceipt ? <ReceiptPage signature={receiptSig} /> : <Pay live={live} />}</main>
      <footer className="wrap foot">
        <div className="foot-brand"><Mark size={22} /><span>Aequum · <i>aequum</i> is Latin for fair</span></div>
        <div>
          Prices: Data provided by <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">CoinGecko</a> · Exit quotes: Jupiter · Payouts on Solana mainnet ·{" "}
          <a href="https://github.com/phoenix-2203/aequum" target="_blank" rel="noreferrer">Source</a>
        </div>
        <div className="muted">Built for the Long Tail hackathon. Not financial or tax advice.</div>
      </footer>
    </>
  );
}
