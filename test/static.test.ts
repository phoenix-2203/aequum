import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { server, staticFile } from "../src/server/main.js";

/** A stand-in for ServerResponse that records what was written. */
function fakeRes() {
  const r = { status: 0, headers: {} as Record<string, string>, body: "", headersSent: false,
    writeHead(s: number, h: Record<string, string>) { if (r.headersSent) throw new Error("ERR_HTTP_HEADERS_SENT"); r.status = s; r.headers = h; r.headersSent = true; return r; },
    end(b?: Buffer | string) { r.body = b ? b.toString() : ""; } };
  return r;
}

async function site() {
  const root = await mkdtemp(join(tmpdir(), "aequum-dist-"));
  await mkdir(join(root, "assets"));
  await writeFile(join(root, "index.html"), "<!doctype html>app");
  await writeFile(join(root, "assets", "a-123.js"), "js");
  return root;
}

describe("static files", () => {
  it("answers a directory path with the app instead of crashing", async () => {
    const root = await site();
    for (const p of ["/assets", "/assets/", "/"]) {
      const res = fakeRes();
      await staticFile(p, res as never, root);
      expect(res.status).toBe(200);
      expect(res.body).toContain("app");
    }
  });

  it("serves hashed assets with a long cache, and never leaves the folder", async () => {
    const root = await site();
    const a = fakeRes();
    await staticFile("/assets/a-123.js", a as never, root);
    expect(a.body).toBe("js");
    expect(a.headers["cache-control"]).toContain("immutable");
    expect(a.headers["x-frame-options"]).toBe("DENY");
    for (const p of ["/../../etc/passwd", "/%2e%2e/%2e%2e/etc/passwd", "/%E0%A4%A"]) {
      const r = fakeRes();
      await staticFile(p, r as never, root);
      expect(r.body).toContain("app");
    }
  });

  it("keeps serving after a request for a directory", async () => {
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const port = (server.address() as AddressInfo).port;
    const get = (path: string) => new Promise<number>((ok, bad) => {
      request({ port, path, host: "127.0.0.1" }, (r) => { r.resume(); r.on("end", () => ok(r.statusCode ?? 0)); }).on("error", bad).end();
    });
    const post = (path: string, body: unknown) => new Promise<number>((ok, bad) => {
      const r = request({ port, path, host: "127.0.0.1", method: "POST", headers: { "content-type": "application/json" } }, (x) => { x.resume(); x.on("end", () => ok(x.statusCode ?? 0)); });
      r.on("error", bad); r.end(JSON.stringify(body));
    });
    try {
      // The RPC relay refuses empty and oversized batches before calling upstream.
      const call = { jsonrpc: "2.0", id: 1, method: "getBalance", params: [] };
      expect(await post("/api/rpc", [])).toBe(400);
      expect(await post("/api/rpc", Array(21).fill(call))).toBe(400);
      expect(await post("/api/rpc", { ...call, method: "requestAirdrop" })).toBe(403);
      await get("/assets");
      await get("/src");
      expect(await get("/api/nope")).toBe(404); // the process is still up and answering
    } finally {
      await new Promise((ok) => server.close(ok));
    }
  });
});
