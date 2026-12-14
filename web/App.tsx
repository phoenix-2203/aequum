import { useEffect, useState } from "react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { Pay } from "./Pay";
import { ReceiptPage } from "./Receipt";

export function navigate(path: string) {
  history.pushState(null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
}

export function App() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  const receiptSig = /^\/r\/([1-9A-HJ-NP-Za-km-z]{64,90})$/.exec(path)?.[1];

  return (
    <div className="page">
      <header className="top">
        <a className="brand" href="/" onClick={(e) => { e.preventDefault(); navigate("/"); }}>
          <span className="mark" aria-hidden>=</span> Aequum
        </a>
        <nav>
          <a href="/r" onClick={(e) => { e.preventDefault(); navigate("/r"); }}>Check a payout</a>
          <WalletMultiButton />
        </nav>
      </header>
      <main>{path.startsWith("/r") ? <ReceiptPage signature={receiptSig} /> : <Pay />}</main>
      <footer className="foot">
        <span>
          Prices: <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">Data by CoinGecko API</a>. Exit quotes: Jupiter. Payouts on Solana mainnet.
        </span>
        <span>Not financial or tax advice.</span>
      </footer>
    </div>
  );
}
