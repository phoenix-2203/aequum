// HTTP server: the API, a narrow Solana RPC relay for the browser, and the built web app.
import "./env.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import type { RateSheet } from "../core/sheet.js";
import { sheetHash } from "../core/sheet.js";
import { buildSheet } from "./build.js";
import { coingeckoConfig, DataError } from "./coingecko.js";
import { RPC_URL } from "./chain.js";
import { verifyPayout } from "./verify.js";
import { curve, estimate, live } from "./live.js";

const PORT = Number(process.env.PORT ?? 8787);
const ROOT = resolve(process.cwd());
const SHEETS = join(ROOT, "data", "sheets");
const DIST = join(ROOT, "dist");

export async function saveSheet(sheet: RateSheet): Promise<string> {
  const hash = sheetHash(sheet);
  await mkdir(SHEETS, { recursive: true });
  await writeFile(join(SHEETS, `${hash}.json`), JSON.stringify(sheet, null, 2));
  return hash;
}

export async function loadSheet(hash: string): Promise<RateSheet | null> {
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  try {
    const sheet = JSON.parse(await readFile(join(SHEETS, `${hash}.json`), "utf8")) as RateSheet;
    return sheetHash(sheet) === hash ? sheet : null;
  } catch {
    return null;
  }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function body(req: IncomingMessage, limit = 64_000): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new DataError("request too large", 413);
    chunks.push(c as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"); } catch { throw new DataError("body is not JSON", 400); }
}

// The browser needs a few RPC calls (balances, blockhash, send, confirm). Relay only those.
const RPC_ALLOWED = new Set([
  "getLatestBlockhash", "getAccountInfo", "getMultipleAccounts", "getTokenAccountsByOwner", "getBalance",
  "sendTransaction", "getSignatureStatuses", "getBlockHeight", "getTokenAccountBalance", "simulateTransaction",
  "getMinimumBalanceForRentExemption", "getFeeForMessage", "isBlockhashValid", "getEpochInfo",
]);

async function relayRpc(req: IncomingMessage, res: ServerResponse) {
  const payload = await body(req, 200_000);
  const calls = Array.isArray(payload) ? payload : [payload];
  for (const c of calls) {
    if (!c || typeof c !== "object" || !RPC_ALLOWED.has((c as { method?: string }).method ?? ""))
      return send(res, 403, { jsonrpc: "2.0", id: (c as { id?: unknown })?.id ?? null, error: { code: -32601, message: "method not relayed" } });
  }
  const r = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  res.writeHead(r.status, { "content-type": "application/json" });
  res.end(await r.text());
}

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };

async function staticFile(path: string, res: ServerResponse) {
  const clean = path.split("?")[0];
  let file = join(DIST, clean);
  if (!file.startsWith(DIST) || !existsSync(file) || clean === "/") file = join(DIST, "index.html");
  if (!existsSync(file)) return send(res, 404, { error: "web app not built: run npm run build" });
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(await readFile(file));
}

export const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  try {
    if (req.method === "GET" && url.pathname === "/api/health") return send(res, 200, { ok: true, coingecko: coingeckoConfig(), rpc: RPC_URL.replace(/api-key=[^&]+/, "api-key=…") });
    if (req.method === "GET" && url.pathname === "/api/live") return send(res, 200, await live());
    if (req.method === "GET" && url.pathname === "/api/curve") {
      try { return send(res, 200, await curve(url.searchParams.get("token") ?? "")); }
      catch (e) { if (e instanceof DataError) throw e; return send(res, 400, { error: (e as Error).message }); }
    }
    if (req.method === "GET" && url.pathname === "/api/estimate") {
      try {
        return send(res, 200, await estimate(url.searchParams.get("token") ?? "", Number(url.searchParams.get("usd"))));
      } catch (e) {
        if (e instanceof DataError) throw e;
        return send(res, 400, { error: (e as Error).message });
      }
    }
    if (req.method === "POST" && url.pathname === "/api/sheet") {
      const result = await buildSheet((await body(req)) as never);
      await saveSheet(result.sheet);
      return send(res, 200, result);
    }
    const sm = /^\/api\/sheet\/([0-9a-f]{64})$/.exec(url.pathname);
    if (req.method === "GET" && sm) {
      const sheet = await loadSheet(sm[1]);
      return sheet ? send(res, 200, sheet) : send(res, 404, { error: "no sheet with that hash" });
    }
    const rm = /^\/api\/receipt\/([1-9A-HJ-NP-Za-km-z]{64,90})$/.exec(url.pathname);
    if (req.method === "GET" && rm) return send(res, 200, await verifyPayout(rm[1], loadSheet, url.searchParams.get("refetch") !== "0"));
    if (req.method === "POST" && url.pathname === "/api/rpc") return await relayRpc(req, res);
    if (url.pathname.startsWith("/api/")) return send(res, 404, { error: "unknown endpoint" });
    return await staticFile(url.pathname, res);
  } catch (e) {
    const status = e instanceof DataError ? e.status : 500;
    if (status === 500) console.error(e);
    return send(res, status, { error: (e as Error).message });
  }
});

if (process.argv[1] && resolve(process.argv[1]).endsWith(join("server", "main.ts"))) {
  server.listen(PORT, () => {
    const cg = coingeckoConfig();
    console.log(`Aequum on http://localhost:${PORT}  (CoinGecko ${cg.plan}${cg.hasKey ? "" : ", no key: listed tokens only"})`);
  });
}
