# UI test of token search on a local server (live CoinGecko): type "bonk", pick BONK, mint field is filled.
import os
from playwright.sync_api import sync_playwright
OUT = os.environ.get("OUT", "/tmp")
with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path=os.environ.get("CHROME") or None, args=["--no-sandbox"])
    for scheme in ("light", "dark"):
        page = br.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme=scheme)
        page.goto("http://localhost:8799/app")
        page.fill("input[aria-label='Search tokens by name or symbol']", "bonk")
        page.wait_for_selector("ul.hits button", timeout=60000)
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        box = page.locator("ul.hits").bounding_box()
        page.screenshot(path=f"{OUT}/search-{scheme}.png", clip={"x": 0, "y": box["y"] - 120, "width": 390, "height": min(box["height"] + 220, 700)})
        page.locator("ul.hits button").first.click()
        assert page.input_value("#mint") == "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", page.input_value("#mint")
        page.close()
    br.close()
print("SEARCH OK")
