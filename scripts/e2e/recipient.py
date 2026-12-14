# UI test of a recipient's own receipt view on the real vested mainnet payout.
# Needs the proof sheets in data/sheets (cp proof/sheets/*.json data/sheets/) and a local server on 8799.
import json, os, sys
from playwright.sync_api import sync_playwright
SIG = "9pP3jqFErbtmVWPEYMLSDGCeWBBwMrdaURuFRuNGQRNcQtwAa3ffE1dNdn9BnGNp1dax8ZXBX3DiMgsy4F6MegD"
TO = json.load(open("proof/sheets/f4b161befdbe0d7921f8b7768c51ad528e2a509d8cbab31a715b9fb9118152fe.json"))["lines"][0]["recipient"]
OUT = os.environ.get("OUT", "/tmp")
with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path=os.environ.get("CHROME") or None, args=["--no-sandbox"])
    for scheme in ("light", "dark"):
        page = br.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme=scheme)
        page.goto(f"http://localhost:8799/r/{SIG}?to={TO}")
        page.wait_for_selector(".mine", timeout=90000)
        t = page.locator(".mine").inner_text()
        assert "your payout" in t.lower() and "Your line locked for the recipient in full" in t and "Claim on lock.jup.ag" in t, t
        assert page.locator("table.tbl tbody tr").count() == 1
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        page.locator(".mine").screenshot(path=f"{OUT}/recipient-{scheme}.png")
        if scheme == "light": print(t)
        page.close()
    br.close()
print("RECIPIENT VIEW OK")
