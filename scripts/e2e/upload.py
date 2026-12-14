# UI test of the CSV upload: per-row errors, labels kept in the browser, no sideways scroll at 390px.
# Run against a local server (PORT=8799 npm start): python3 scripts/e2e/upload.py
import os, re, tempfile
from playwright.sync_api import sync_playwright
A, B = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"
csv = f'address,amount,label\n{A},"1,200.50",Alice (design)\n{B},20,Bob\nnot-an-address,5,x\n{A},12.5.1,y\n'
f = tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False); f.write(csv); f.close()
OUT = os.environ.get("OUT", "/tmp")
with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path=os.environ.get("CHROME") or None, args=["--no-sandbox"])
    for scheme in ("light", "dark"):
        page = br.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme=scheme)
        page.route("**/api/live", lambda r: r.fulfill(status=200, content_type="application/json", body='{"updatedAt":"x","tokens":[],"errors":[]}'))
        page.goto("http://localhost:8799/app"); page.wait_for_timeout(500)
        page.set_input_files("input[type=file]", f.name); page.wait_for_timeout(300)
        note = page.locator(".msg.warn").inner_text()
        assert "Read 2 recipients" in note and "Row 4" in note and "Row 5" in note, note
        assert page.input_value("#recips") == f"{A}, 1200.50 # Alice (design)\n{B}, 20 # Bob"
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        page.locator("#recips").scroll_into_view_if_needed()
        page.screenshot(path=f"{OUT}/upload-{scheme}.png", clip={"x": 0, "y": page.locator("#recips").bounding_box()["y"] - 80, "width": 390, "height": 560})
        page.close()
    br.close()
print("UPLOAD OK")
