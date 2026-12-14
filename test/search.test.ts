import { describe, expect, it } from "vitest";
import { joinSearch } from "../src/server/coingecko.js";

describe("token search", () => {
  const solana = new Map([["bonk", "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"], ["babybonk-3", "Baby111111111111111111111111111111111111111"], ["unranked", "Unr1111111111111111111111111111111111111111"]]);
  it("keeps only coins with a Solana mint, best market-cap rank first", () => {
    const hits = joinSearch([
      { id: "babybonk-3", name: "Baby Bonk", symbol: "babybonk", market_cap_rank: 3432 },
      { id: "bitci-bonk", name: "Bitci Bonk", symbol: "bbk", market_cap_rank: 3848 }, // not on Solana
      { id: "unranked", name: "Unranked", symbol: "unr", market_cap_rank: null },
      { id: "bonk", name: "Bonk", symbol: "bonk", market_cap_rank: 160 },
    ], solana);
    expect(hits.map((h) => h.symbol)).toEqual(["BONK", "BABYBONK", "UNR"]);
    expect(hits[0].mint).toBe("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
  });
  it("caps the list", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: "bonk", name: `B${i}`, symbol: "b", market_cap_rank: i }));
    expect(joinSearch(many, solana)).toHaveLength(8);
  });
});
