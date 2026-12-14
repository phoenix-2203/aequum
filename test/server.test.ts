import { describe, expect, it } from "vitest";
import { allow } from "../src/server/main.js";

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
