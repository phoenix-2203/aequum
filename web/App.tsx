import { useEffect, useState } from "react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { Landing } from "./Landing";
import { Pay } from "./Pay";
import { ReceiptPage } from "./Receipt";
import { Mark, ThemeToggle, Ticker, useLive } from "./ui";

export function navigate(path: string) {
  history.pushState(null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
  if (!path.includes("#")) scrollTo({ top: 0 });
}
const link = (path: string) => (e: React.MouseEvent) => { e.preventDefault(); navigate(path); };

export function App() {
  const [path, setPath] = useState(location.pathname);
  const live = useLive();
  useEffect(() => {
    const on = () => setPath(location.pathname);
    addEventListener("popstate", on);
    return () => removeEventListener("popstate", on);
  }, []);
  const receiptSig = /^\/r\/([1-9A-HJ-NP-Za-km-z]{64,90})$/.exec(path)?.[1];
  const page = path.startsWith("/r") ? "receipt" : path.startsWith("/app") ? "app" : "home";
  const anchor = (id: string) => (page === "home" ? `#${id}` : `/#${id}`);

  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <div className="wrap top-in">
          <a className="brand" href="/" onClick={link("/")}><Mark /> <span>Aequum</span></a>
          <nav className="nav" aria-label="Main">
            <a href={anchor("problem")}>Problem</a>
            <a href={anchor("how")}>How it works</a>
            <a href={anchor("who")}>Who it's for</a>
            <a href={anchor("compare")}>Compare</a>
            <a href={anchor("faq")}>FAQ</a>
            <a href="/r" className={page === "receipt" ? "on" : ""} onClick={link("/r")}>Check a payout</a>
          </nav>
          <div className="top-right">
            <ThemeToggle />
            {page === "app" ? <WalletMultiButton /> : <a className="btn btn-primary btn-sm" href="/app" onClick={link("/app")}>Open app</a>}
          </div>
        </div>
      </header>
      <Ticker live={live} />
      <main id="main">{page === "receipt" ? <ReceiptPage signature={receiptSig} /> : page === "app" ? <Pay /> : <Landing live={live} />}</main>
      <footer className="foot">
        <div className="wrap foot-in">
          <div>
            <a className="brand" href="/" onClick={link("/")}><Mark size={44} /> <span>Aequum</span></a>
            <p style={{ marginTop: 10, maxWidth: 360 }}>Pay a dollar amount in a Solana token, at a fair rate anyone can check. <i>Aequum</i> is Latin for fair.</p>
          </div>
          <div>
            <h4>Product</h4>
            <a href="/app" onClick={link("/app")}>Price a payout</a>
            <a href="/r" onClick={link("/r")}>Check a payout</a>
            <a href={anchor("how")}>How it works</a>
            <a href={anchor("faq")}>FAQ</a>
          </div>
          <div>
            <h4>Data and code</h4>
            <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">Data provided by CoinGecko</a>
            <a href="https://jup.ag" target="_blank" rel="noreferrer">Exit quotes: Jupiter</a>
            <a href="https://github.com/phoenix-2203/aequum" target="_blank" rel="noreferrer">Source on GitHub (MIT)</a>
            <span style={{ display: "block", paddingTop: 3 }}>Built for the Long Tail hackathon. Not financial or tax advice.</span>
          </div>
        </div>
      </footer>
    </>
  );
}
