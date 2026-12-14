import { describe, expect, it } from "vitest";
import { parseRecipients } from "../web/api.js";

const A = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

describe("pasted recipients", () => {
  it("reads plain, dollar-signed and thousands-grouped amounts", () => {
    const r = parseRecipients(`${A}, 500\n${A} $1,200.50\n${A};\t12000\n# a comment\n\n${A},1,000,000`);
    expect(r.errors).toEqual([]);
    expect(r.lines.map((l) => l.usd)).toEqual(["500", "1200.50", "12000", "1000000"]);
  });

  it("refuses a decimal comma instead of turning 500,5 into 5005", () => {
    const r = parseRecipients(`${A}, 500,5\n${A}, 1,20`);
    expect(r.lines).toEqual([]);
    expect(r.errors).toHaveLength(2);
    expect(r.errors[0]).toMatch(/Line 1: "500,5" is not a dollar amount/);
  });

  it("names the line of a malformed row", () => {
    expect(parseRecipients(`${A}, 5\nnot an address 5`).errors).toEqual(['Line 2: expected "wallet address, dollar amount"']);
  });
});
