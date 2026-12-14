import { describe, expect, it } from "vitest";
import { csvRows, parseRecipients, parseRecipientsCsv } from "../web/api.js";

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

describe("recipient labels and CSV upload", () => {
  const B = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
  it("keeps a trailing # label with the line", () => {
    const r = parseRecipients(`${A}, 500 # Alice, design\n# whole-line comment\n${B} 20`);
    expect(r.errors).toEqual([]);
    expect(r.lines).toEqual([{ recipient: A, usd: "500", label: "Alice, design" }, { recipient: B, usd: "20" }]);
  });

  it("reads a CSV file with a header, quotes and labels, and reports every bad row", () => {
    const file = `﻿address,amount,label\r\n${A},"1,200.50",Alice\r\n${B},20,"Bob, ""QA"""\r\nnot-an-address,5,x\r\n${A},500,5\r\n${B},12.5.1,y\r\n`;
    const r = parseRecipientsCsv(file);
    expect(r.count).toBe(3);
    expect(r.errors).toEqual(['Row 4: "not-an-address" is not a Solana address', 'Row 6: "12.5.1" is not a dollar amount']);
    expect(r.text.split("\n")).toEqual([`${A}, 1200.50 # Alice`, `${B}, 20 # Bob, "QA"`, `${A}, 500 # 5`]);
    // What the upload writes into the list parses back to the same lines.
    expect(parseRecipients(r.text).lines.map((l) => l.usd)).toEqual(["1200.50", "20", "500"]);
  });

  it("splits CSV rows on commas, semicolons and tabs outside quotes", () => {
    expect(csvRows('a,"b,c";d\te\n"x""y"')).toEqual([["a", "b,c", "d", "e"], ['x"y']]);
  });
});
