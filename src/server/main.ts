// HTTP server: the API, a narrow Solana RPC relay for the browser, and the built web app.
import "./env.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import type { RateSheet } from "../core/sheet.js";
import { ruleLabel, sheetHash } from "../core/sheet.js";
import { buildSheet } from "./build.js";
import { coingeckoConfig, DataError, searchTokens } from "./coingecko.js";
import { RPC_URL } from "./chain.js";
import { paidState, verifyPayout } from "./verify.js";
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

/** How many other sheets this payer priced in the `windowSec` before `createdAt`: shows shopping for a rule. */
export async function otherSheetsBefore(payer: string, createdAt: string, hash: string, windowSec = 600): Promise<number> {
  const until = Date.parse(createdAt), from = until - windowSec * 1000;
  let n = 0;
  try {
    for (const f of await readdir(SHEETS)) {
      if (!f.endsWith(".json") || f.startsWith(hash)) continue;
      const st = await stat(join(SHEETS, f));
      if (st.mtimeMs < from - 60_000 || st.mtimeMs > until + 60_000) continue;
      const s = JSON.parse(await readFile(join(SHEETS, f), "utf8")) as RateSheet;
      const t = Date.parse(s.createdAt);
      if (s.payer === payer && t >= from && t < until) n++;
    }
  } catch { /* no sheets yet */ }
  return n;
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

/** Sent with every reply: no MIME sniffing, no framing (the pay page must not be clickjacked), no full referrers. */
export const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
  "referrer-policy": "strict-origin-when-cross-origin",
};

/** Sheets priced without a wallet name the System Program as payer. It can never sign, so they are never stored. */
export const PREVIEW_PAYER = "11111111111111111111111111111111";

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { ...SECURITY_HEADERS, "content-type": "application/json", "cache-control": "no-store" });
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
  if (calls.length === 0 || calls.length > 20) return send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "send 1 to 20 calls at a time" } });
  for (const c of calls) {
    if (!c || typeof c !== "object" || !RPC_ALLOWED.has((c as { method?: string }).method ?? ""))
      return send(res, 403, { jsonrpc: "2.0", id: (c as { id?: unknown })?.id ?? null, error: { code: -32601, message: "method not relayed" } });
  }
  let r: Response, text: string;
  try {
    r = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20_000) });
    text = await r.text();
  } catch (e) {
    return send(res, 502, { jsonrpc: "2.0", id: null, error: { code: -32603, message: `Solana RPC unreachable: ${(e as Error).message}` } });
  }
  res.writeHead(r.status, { "content-type": "application/json" });
  res.end(text);
}

const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };

/** A regular file inside `root`, or null. Directories and anything outside `root` are never served. */
async function fileIn(root: string, rel: string): Promise<string | null> {
  const file = resolve(join(root, rel));
  if (file !== root && !file.startsWith(root + sep)) return null;
  try { return (await stat(file)).isFile() ? file : null; } catch { return null; }
}

/** Serve a file from the built app; any other path gets the app's index.html (client-side routes). */
export async function staticFile(path: string, res: ServerResponse, root = DIST) {
  let clean = path.split("?")[0];
  try { clean = decodeURIComponent(clean); } catch { /* malformed escape: look it up as written */ }
  const file = (clean !== "/" && (await fileIn(root, clean))) || (await fileIn(root, "index.html"));
  if (!file) return send(res, 404, { error: "web app not built: run npm run build" });
  const body = await readFile(file); // read before writing headers, so a read error can still get a clean reply
  const hashed = clean.startsWith("/assets/");
  res.writeHead(200, { ...SECURITY_HEADERS, "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache" });
  res.end(body);
}

/** Simple per-IP limits so a bot can't drain the CoinGecko and Jupiter quotas or the RPC relay. */
const LIMITS: Record<string, { max: number; windowMs: number }> = {
  sheet: { max: 12, windowMs: 60_000 },   // each sheet makes about ten upstream calls
  receipt: { max: 30, windowMs: 60_000 },
  rpc: { max: 300, windowMs: 60_000 },
  estimate: { max: 30, windowMs: 60_000 },
  search: { max: 30, windowMs: 60_000 }, // each new amount costs up to three Jupiter quotes
};
const MAX_KEYS = 10_000;
const hits = new Map<string, number[]>();
export function allow(kind: keyof typeof LIMITS, ip: string, now = Date.now()): boolean {
  const { max, windowMs } = LIMITS[kind];
  const key = `${kind}:${ip}`;
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) { hits.set(key, recent); return false; }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > MAX_KEYS) {
    // Drop addresses with nothing recent first, then the oldest that aren't blocked; never wipe every limit at once.
    for (const [k, ts] of hits) if (!ts.some((t) => now - t < LIMITS[k.split(":")[0]]?.windowMs)) hits.delete(k);
    // Addresses at their limit are kept, so flooding the map with new addresses can't lift a block.
    for (const [k, ts] of hits) { if (hits.size <= MAX_KEYS) break; if (k !== key && ts.length < (LIMITS[k.split(":")[0]]?.max ?? 0)) hits.delete(k); }
  }
  return true;
}
const clientIp = (req: IncomingMessage) => String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "?";
const tooMany = (res: ServerResponse) => send(res, 429, { error: "Too many requests from this address. Wait a minute and try again." });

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
      if (!allow("estimate", clientIp(req))) return tooMany(res);
      try {
        return send(res, 200, await estimate(url.searchParams.get("token") ?? "", Number(url.searchParams.get("usd"))));
      } catch (e) {
        if (e instanceof DataError) throw e;
        return send(res, 400, { error: (e as Error).message });
      }
    }
    if (req.method === "GET" && url.pathname === "/api/tokens") {
      if (!allow("search", clientIp(req))) return tooMany(res);
      return send(res, 200, { tokens: await searchTokens(url.searchParams.get("q") ?? "") });
    }
    if (req.method === "POST" && url.pathname === "/api/sheet") {
      if (!allow("sheet", clientIp(req))) return tooMany(res);
      const result = await buildSheet((await body(req)) as never);
      if (result.sheet.payer !== PREVIEW_PAYER) await saveSheet(result.sheet);
      return send(res, 200, result);
    }
    const sm = /^\/api\/sheet\/([0-9a-f]{64})$/.exec(url.pathname);
    if (req.method === "GET" && sm) {
      const sheet = await loadSheet(sm[1]);
      return sheet ? send(res, 200, sheet) : send(res, 404, { error: "no sheet with that hash" });
    }
    const pm = /^\/api\/paid\/([0-9a-f]{64})$/.exec(url.pathname);
    if (req.method === "GET" && pm) {
      if (!allow("receipt", clientIp(req))) return tooMany(res);
      const st = await paidState(pm[1], loadSheet);
      return st ? send(res, 200, st) : send(res, 404, { error: "no sheet with that hash" });
    }
    const rm = /^\/api\/receipt\/([1-9A-HJ-NP-Za-km-z]{64,90})$/.exec(url.pathname);
    if (req.method === "GET" && rm && !allow("receipt", clientIp(req))) return tooMany(res);
    if (req.method === "GET" && rm) {
      const r = await verifyPayout(rm[1], loadSheet, url.searchParams.get("refetch") !== "0");
      if (r.sheet && r.hash) {
        const a = r.sheet.alternatives;
        if (a) r.checks.push({ name: "Other rate rules at pricing time", ok: null, detail: `spot $${a.spot} · 7-day $${a.avg7} · 30-day $${a.avg30} per ${r.sheet.token.symbol}; this payout used ${ruleLabel(r.sheet.rule)}. For information: the prices behind the other rules aren't stored in the sheet, so these aren't checked` });
        try {
          const st = await paidState(r.hash, async (h) => (h === r.hash ? r.sheet : null));
          if (st) {
            const others = new Set(st.paid.flatMap((p) => p.signatures).filter((x) => x !== r.signature));
            r.checks.push({
              name: "Every line of this sheet, across its transactions",
              // Every line paid exactly once is a pass; a line paid twice fails; anything partial stays informational.
              ok: st.twice.length ? false : st.complete && st.unpaid.length === 0 ? true : null,
              detail: `${st.paid.length} of ${st.lines} lines paid${others.size ? ` (${others.size} other transaction${others.size > 1 ? "s" : ""})` : ""}`
                + (st.unpaid.length ? `; unpaid: ${st.unpaid.join(", ")}` : "")
                + (st.twice.length ? `; WARNING: paid more than once: line ${st.twice.join(", ")}` : "")
                + (st.complete ? "" : "; the payer's history was too long to read in full"),
            });
          }
        } catch { /* best effort: the receipt stands on its own checks */ }
        const n = await otherSheetsBefore(r.sheet.payer, r.sheet.createdAt, r.hash);
        r.checks.push({ name: "Other sheets this payer priced in the 10 minutes before", ok: null, detail: n === 0 ? "none" : `${n} other sheet${n > 1 ? "s" : ""} priced (for example after quotes expired)` });
      }
      return send(res, 200, r);
    }
    if (req.method === "POST" && url.pathname === "/api/rpc") return allow("rpc", clientIp(req)) ? await relayRpc(req, res) : tooMany(res);
    if (url.pathname.startsWith("/api/")) return send(res, 404, { error: "unknown endpoint" });
    return await staticFile(url.pathname, res);
  } catch (e) {
    const status = e instanceof DataError ? e.status : 500;
    if (status === 500) console.error(e);
    // If the reply had already started, it can't carry an error: end it rather than throw out of the handler.
    if (res.headersSent) return void res.destroy();
    return send(res, status, { error: (e as Error).message });
  }
});

if (process.argv[1] && resolve(process.argv[1]).endsWith(join("server", "main.ts"))) {
  server.listen(PORT, () => {
    const cg = coingeckoConfig();
    console.log(`Aequum on http://localhost:${PORT}  (CoinGecko ${cg.plan}${cg.hasKey ? "" : ", no key: listed tokens only"})`);
  });
}
