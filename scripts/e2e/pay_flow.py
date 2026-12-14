# Run: npm run build && PORT=8799 npm start, then: python3 scripts/e2e/pay_flow.py   (needs: pip install playwright && playwright install chromium)
# UI test of the pay flow against a local server, with a test Wallet Standard wallet and a scripted chain.
# Chain script: tx1 lands, tx2 is refused in preflight, tx3 gets an ambiguous send error and never lands
# (so it must wait for blockhash expiry). Then "Pay the unpaid lines" must send only lines 9-20.
import base64, json, os, re, subprocess, sys, time
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from playwright.sync_api import sync_playwright

B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
def b58(b):
    n = int.from_bytes(b, "big"); s = ""
    while n: n, r = divmod(n, 58); s = B58[r] + s
    return "1" * (len(b) - len(b.lstrip(b"\0"))) + s

def unb58(s):
    n = 0
    for ch in s: n = n * 58 + B58.index(ch)
    return n.to_bytes(32, "big")
PAYER = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9"; PAYER_BYTES = unb58(PAYER)  # an on-curve public key; this test never signs for real
N = int(os.environ.get("LINES", "20")); OUT = os.environ.get("OUT", "/tmp")
canned = subprocess.check_output(["npx", "tsx", "scripts/e2e/mksheet.ts", PAYER, str(N), f"{OUT}/recips.txt"], cwd=ROOT).decode()
HASH = json.loads(canned)["hash"]
recips = open(f"{OUT}/recips.txt").read()

sends, landed, log = [], set(), []
def memo_of(raw):
    m = re.search(rb"aequum:v1:[0-9a-f]{64}:\d+-\d+", raw); return m.group().decode() if m else None
def sig_of(raw): return b58(raw[1:65])
def ctx(v): return {"context": {"slot": 1}, "value": v}

def rpc_answer(c):
    m, p = c["method"], c.get("params", [])
    if m == "getLatestBlockhash": return ctx({"blockhash": b58(bytes([7] * 32)), "lastValidBlockHeight": 1000})
    if m == "getBlockHeight": return 2000  # past lastValidBlockHeight: anything not on chain can no longer land
    if m == "getBalance": return ctx(5_000_000_000)
    if m == "getMinimumBalanceForRentExemption": return 754475 if p[0] == 165 else 1091800
    if m == "getMultipleAccounts": return ctx([None] * len(p[0]))
    if m == "getAccountInfo":
        return ctx({"data": {"program": "spl-token", "parsed": {"type": "account", "info": {"state": "initialized", "tokenAmount": {"amount": "999999999999", "decimals": 6, "uiAmount": 999999.0, "uiAmountString": "999999"}}}, "space": 165},
                    "executable": False, "lamports": 754475, "owner": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "rentEpoch": 0, "space": 165})
    if m == "sendTransaction":
        raw = base64.b64decode(p[0]); memo = memo_of(raw); sig = sig_of(raw); sends.append(memo); k = len(sends)
        if k == 2: return {"__error": {"code": -32002, "message": "Transaction simulation failed: Error processing Instruction 3: custom program error: 0x1"}}
        if k == 3: return {"__error": {"code": -32005, "message": "Node is behind by 42 slots"}}
        landed.add(sig); return sig
    if m == "getSignatureStatuses":
        return ctx([{"slot": 1, "confirmations": None, "err": None, "confirmationStatus": "confirmed"} if s in landed else None for s in p[0]])
    raise Exception("unexpected " + m)

def on_rpc(route):
    body = json.loads(route.request.post_data); calls = body if isinstance(body, list) else [body]; out = []
    for c in calls:
        a = rpc_answer(c); log.append(c["method"])
        out.append({"jsonrpc": "2.0", "id": c["id"], "error": a["__error"]} if isinstance(a, dict) and "__error" in a else {"jsonrpc": "2.0", "id": c["id"], "result": a})
    route.fulfill(status=200, content_type="application/json", body=json.dumps(out if isinstance(body, list) else out[0]))

def on_paid(route):
    # The chain as scripted: only lines from transactions that landed are paid.
    paid = set()
    # tx1 paid lines from the first memo; resume transactions that landed too.
    for i, memo in enumerate(sends):
        if i in (1, 2): continue
        a, b = map(int, memo.rsplit(":", 1)[1].split("-")); paid |= set(range(a, b + 1))
    unpaid = [n for n in range(1, N + 1) if n not in paid]
    route.fulfill(status=200, content_type="application/json", body=json.dumps({"hash": HASH, "lines": N, "paid": [], "unpaid": unpaid, "twice": [], "complete": True}))

WALLET_JS = """
(() => {
  const pk = new Uint8Array(%s); const address = %s;
  const account = { address, publicKey: pk, chains: ["solana:mainnet"], features: ["solana:signTransaction"] };
  const sign = (bytes) => { const out = new Uint8Array(bytes); for (let i = 1; i < 65; i++) out[i] = (i * 7 + window.__n) & 255; window.__n = (window.__n || 1) + 1; return out; };
  const wallet = {
    version: "1.0.0", name: "Test Wallet", icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnLz4=",
    chains: ["solana:mainnet"], accounts: [account],
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
      "standard:events": { version: "1.0.0", on: () => () => {} },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0],
        signTransaction: async (...inputs) => { window.__signCalls = (window.__signCalls || 0) + 1; return inputs.map((i) => ({ signedTransaction: sign(i.transaction) })); } },
    },
  };
  const cb = ({ register }) => register(wallet);
  try { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: cb })); } catch {}
  window.addEventListener("wallet-standard:app-ready", ({ detail }) => cb(detail));
})();
""" % (json.dumps(list(PAYER_BYTES)), json.dumps(PAYER))

def shot(page, name): page.screenshot(path=f"{OUT}/{name}.png", full_page=True)

with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path=os.environ.get("CHROME") or None, args=["--no-sandbox"])
    page = br.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme=os.environ.get("SCHEME", "light"))
    page.add_init_script(WALLET_JS)
    page.on("console", lambda m: print("CONSOLE", m.type, m.text[:200]) if m.type in ("error", "warning") else None)
    page.route("**/api/rpc", on_rpc)
    page.route("**/api/sheet", lambda r: r.fulfill(status=200, content_type="application/json", body=canned))
    page.route(f"**/api/paid/{HASH}", on_paid)
    page.route("**/api/live", lambda r: r.fulfill(status=200, content_type="application/json", body='{"updatedAt":"x","tokens":[],"errors":[]}'))
    page.goto("http://localhost:8799/app"); page.wait_for_timeout(800)
    page.locator(".wallet-adapter-button").first.click(); page.get_by_text("Test Wallet").first.click(); page.wait_for_timeout(500)
    page.fill("#recips", recips); page.get_by_role("button", name=re.compile("Price it")).click()
    try: page.wait_for_selector("text=Before signing", timeout=15000)
    except Exception: shot(page, "fail"); print("RPC LOG", log[-20:]); print(page.locator("main").inner_text()[-1500:]); raise
    shot(page, "1-priced")
    est = page.locator(".fees .hint").inner_text(); print("ESTIMATE:", est)
    page.get_by_role("button", name=re.compile(r"Pay \d+ recipients")).click()
    page.wait_for_selector("text=Pay the unpaid lines", timeout=30000); shot(page, "2-partial")
    statuses = page.locator("ul.sent li").all_inner_texts(); print("AFTER FIRST TRY:", [s.split("\n")[:3] for s in statuses])
    page.get_by_role("button", name=re.compile("Pay the unpaid lines")).click()
    page.wait_for_function("() => ![...document.querySelectorAll('ul.sent .pill')].some(p => p.textContent === 'pending') && document.querySelectorAll('ul.sent li').length >= 5", timeout=30000)
    page.wait_for_timeout(500); shot(page, "3-resumed")
    print("SENT MEMOS:", [m.rsplit(":", 1)[1] for m in sends])
    print("FINAL:", [" ".join(s.split("\n")[:2]) for s in page.locator("ul.sent li").all_inner_texts()])
    print("UNPAID BUTTON GONE:", page.get_by_role("button", name=re.compile("Pay the unpaid lines")).count() == 0)
    # Re-pricing the same list must be refused: every recipient is now paid.
    page.get_by_role("button", name=re.compile("Price it")).click(); page.wait_for_timeout(300)
    print("GUARD:", page.locator("[role=alert]").first.inner_text()[:160]); shot(page, "4-guard")
    page.get_by_role("button", name=re.compile("Remove the")).click()
    print("LIST AFTER REMOVE:", repr(page.input_value("#recips")))
    print("NO SIDEWAYS SCROLL:", page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"))
    print("SIGN CALLS:", page.evaluate("window.__signCalls"))
    assert [m.rsplit(":", 1)[1] for m in sends] == ["1-8", "9-16", "17-20", "9-16", "17-20"], sends
    assert page.get_by_role("button", name=re.compile("Pay the unpaid lines")).count() == 0
    assert page.input_value("#recips") == ""
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    print("PAY FLOW OK")
    br.close()
