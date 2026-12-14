import { describe, expect, it } from "vitest";
import { factsFrom } from "../src/server/chain.js";

const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

describe("mint facts", () => {
  it("takes the higher of the current and next transfer fee", () => {
    const f = factsFrom(T22, { decimals: 6, extensions: [{ extension: "transferFeeConfig", state: {
      olderTransferFee: { transferFeeBasisPoints: 100, maximumFee: 5 }, newerTransferFee: { transferFeeBasisPoints: 250, maximumFee: 3 } } }] });
    expect(f.transferFee).toEqual({ bps: 250, maxFee: "5" });
    expect(f.blockers).toEqual([]);
  });
  it("refuses hooks, non-transferable, paused and default-frozen mints", () => {
    const f = factsFrom(T22, { decimals: 6, extensions: [
      { extension: "transferHook", state: { programId: "Hook111111111111111111111111111111111111111" } },
      { extension: "nonTransferable", state: {} },
      { extension: "pausableConfig", state: { paused: true } },
      { extension: "defaultAccountState", state: { accountState: "frozen" } },
    ] });
    expect(f.blockers).toHaveLength(4);
    expect(f.blockers[3]).toMatch(/start frozen/);
  });
  it("lets an unfrozen default state and an empty hook through", () => {
    const f = factsFrom(T22, { decimals: 9, extensions: [
      { extension: "defaultAccountState", state: { accountState: "initialized" } },
      { extension: "transferHook", state: { programId: null } },
    ] });
    expect(f.blockers).toEqual([]);
    expect(f.program).toBe("token-2022");
  });
});
