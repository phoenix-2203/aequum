# Run: npm run build && PORT=8799 npm start, then: python3 scripts/e2e/swap_flow.py
# UI test: a payer short of the payout token sees the embedded Jupiter swap, set to the exact token and amount missing.
# The chain is scripted (the payer holds almost none of the token); the Jupiter Plugin itself loads from plugin.jup.ag.
import json, os, re, subprocess, sys
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.argv = sys.argv[:1]
from playwright.sync_api import sync_playwright
src = open(os.path.join(ROOT, "scripts/e2e/pay_flow.py")).read()
exec(src[src.index("B58 ="):src.index("sends, landed, log")])  # b58 helpers, PAYER, canned sheet, recipients
exec(src[src.index("WALLET_JS ="):src.index("def shot")])  # the test Wallet Standard wallet
OUT = os.environ.get("OUT", "/tmp")
TOKEN_HELD = "1000"  # raw units: far less than the batch sends

def ctx(v): return {"context": {"slot": 1}, "value": v}
def answer(c):
    m, p = c["method"], c.get("params", [])
    if m == "getLatestBlockhash": return ctx({"blockhash": b58(bytes([7] * 32)), "lastValidBlockHeight": 1000})
    if m == "getBalance": return ctx(5_000_000_000)
    if m == "getMinimumBalanceForRentExemption": return 754475 if p[0] == 165 else 1091800
    if m == "getMultipleAccounts": return ctx([None] * len(p[0]))
    if m == "getAccountInfo":
        return ctx({"data": {"program": "spl-token", "parsed": {"type": "account", "info": {"state": "initialized", "tokenAmount": {"amount": TOKEN_HELD, "decimals": 6, "uiAmount": 0.001, "uiAmountString": "0.001"}}}, "space": 165},
                    "executable": False, "lamports": 754475, "owner": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "rentEpoch": 0, "space": 165})
    raise Exception("unexpected " + m)
def on_rpc(route):
    body = json.loads(route.request.post_data); calls = body if isinstance(body, list) else [body]
    out = [{"jsonrpc": "2.0", "id": c["id"], "result": answer(c)} for c in calls]
    route.fulfill(status=200, content_type="application/json", body=json.dumps(out if isinstance(body, list) else out[0]))

with sync_playwright() as pw:
    proxy = os.environ.get("HTTPS_PROXY")
    br = pw.chromium.launch(executable_path=os.environ.get("CHROME") or None, args=["--no-sandbox"],
                            proxy={"server": proxy, "bypass": "localhost,127.0.0.1"} if proxy else None)
    page = br.new_context(viewport={"width": 1280, "height": 900}, ignore_https_errors=True).new_page()
    page.add_init_script(WALLET_JS)
    page.on("console", lambda m: print("CONSOLE", m.type, m.text[:160]) if m.type == "error" else None)
    page.route("**/api/rpc", on_rpc)
    page.route("**/api/sheet", lambda r: r.fulfill(status=200, content_type="application/json", body=canned))
    page.route("**/api/live", lambda r: r.fulfill(status=200, content_type="application/json", body='{"updatedAt":"x","tokens":[],"errors":[]}'))
    page.goto("http://localhost:8799/app"); page.wait_for_timeout(800)
    page.locator(".wallet-adapter-button").first.click(); page.get_by_text("Test Wallet").first.click(); page.wait_for_timeout(500)
    page.fill("#recips", recips); page.get_by_role("button", name=re.compile("Price it")).click()
    page.wait_for_selector("text=Swap into", timeout=20000)
    print("SHORTFALL:", page.locator("[role=alert]").first.inner_text()[:200])
    page.get_by_role("button", name=re.compile("Swap into")).click()
    page.wait_for_selector("#jupiter-swap *", timeout=30000); page.wait_for_timeout(6000)
    page.locator(".swap-in").screenshot(path=f"{OUT}/swap.png")
    text = page.locator(".swap-in").inner_text()
    print("SWAP PANEL:", " | ".join(t for t in text.split("\n") if t.strip())[:600])
    assert "short about" in text and "USDC" in text
    print("SWAP FLOW OK")
    br.close()
