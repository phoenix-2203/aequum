import { describe, expect, it } from "vitest";
import { rpc } from "../src/server/chain.js";

/** A fetch that answers from a list, one response per call. */
function fakeFetch(answers: (() => Response)[]) {
  let i = 0;
  const f = (async () => answers[Math.min(i++, answers.length - 1)]()) as unknown as typeof fetch;
  return { f, calls: () => i };
}
const json = (b: unknown, status = 200) => () => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const html = (status: number) => () => new Response("<html>Too Many Requests</html>", { status });

describe("Solana RPC client", () => {
  it("retries a rate limit and then succeeds", async () => {
    const { f, calls } = fakeFetch([html(429), json({ result: 7 })]);
    expect(await rpc<number>("getSlot", [], f, [1, 1])).toBe(7);
    expect(calls()).toBe(2);
  });

  it("gives a clear error, not a parse error, when the RPC keeps refusing", async () => {
    const { f } = fakeFetch([html(429)]);
    await expect(rpc("getSlot", [], f, [1, 1])).rejects.toThrow(/rate limited/);
  });

  it("reports RPC errors as they are", async () => {
    const { f } = fakeFetch([json({ error: { message: "bad params" } })]);
    await expect(rpc("getSlot", [], f, [])).rejects.toThrow("Solana RPC getSlot: bad params");
  });

  it("retries a dropped connection", async () => {
    let n = 0;
    const f = (async () => { if (n++ === 0) throw new Error("socket hang up"); return json({ result: "ok" })(); }) as unknown as typeof fetch;
    expect(await rpc<string>("getHealth", [], f, [1])).toBe("ok");
  });
});
