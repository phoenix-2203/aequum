import { describe, expect, it } from "vitest";
import { allow, PREVIEW_PAYER, SECURITY_HEADERS } from "../src/server/main.js";

describe("rate limits", () => {
  it("lets 12 sheets a minute through per address, then refuses", () => {
    const t = 1_000_000;
    const results = Array.from({ length: 13 }, (_, i) => allow("sheet", "1.2.3.4", t + i));
    expect(results.slice(0, 12).every(Boolean)).toBe(true);
    expect(results[12]).toBe(false);
    expect(allow("sheet", "5.6.7.8", t)).toBe(true); // other addresses are unaffected
    expect(allow("sheet", "1.2.3.4", t + 61_000)).toBe(true); // and the window resets
  });
});

describe("rate limits under a flood of addresses", () => {
  it("keep a blocked address blocked when many new addresses arrive", () => {
    const t = 5_000_000;
    for (let i = 0; i < 12; i++) allow("sheet", "9.9.9.9", t);
    expect(allow("sheet", "9.9.9.9", t)).toBe(false);
    for (let i = 0; i < 10_050; i++) allow("receipt", `10.0.${i >> 8}.${i & 255}`, t);
    expect(allow("sheet", "9.9.9.9", t + 1)).toBe(false); // the old code cleared every limit here
  });
  it("limits the home-page calculator too", () => {
    const t = 7_000_000;
    const ok = Array.from({ length: 31 }, () => allow("estimate", "8.8.8.8", t));
    expect(ok.filter(Boolean)).toHaveLength(30);
  });
});

describe("headers and storage", () => {
  it("forbids framing and MIME sniffing", () => {
    expect(SECURITY_HEADERS["x-frame-options"]).toBe("DENY");
    expect(SECURITY_HEADERS["x-content-type-options"]).toBe("nosniff");
  });
  it("uses the System Program as the preview payer, which can never sign", () => {
    expect(PREVIEW_PAYER).toBe("11111111111111111111111111111111");
  });
});
