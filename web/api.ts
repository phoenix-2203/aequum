import type { RateSheet, Rule, Warning } from "../src/core/sheet";

export interface BuildResult { sheet: RateSheet; hash: string; warnings: Warning[]; ladder: { usd: string; exitCostPct: string }[] }
export interface Check { name: string; ok: boolean | null; detail: string }
export interface Receipt { signature: string; hash: string | null; first: number | null; last: number | null; blockTime: number | null; slot: number | null; checks: Check[]; ok: boolean; sheet: RateSheet | null }

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const j = await res.json().catch(() => ({ error: `server returned ${res.status}` }));
  if (!res.ok) throw new Error((j as { error?: string }).error ?? `server returned ${res.status}`);
  return j as T;
}

export function buildSheet(body: { payer: string; mint: string; rule: Rule; exitLimitBps: number; split: boolean; lines: { recipient: string; usd?: string; amount?: string }[]; currency?: string; vesting?: { cliffDays: number; durationDays: number; frequencyDays: number } | null }) {
  return call<BuildResult>("/api/sheet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

export function receipt(sig: string) {
  return call<Receipt>(`/api/receipt/${sig}`);
}

/** A dollar amount as people type it: 1200, 1200.50, $1,200.50. Commas only as thousands groups. */
const AMOUNT = /^(?:\$|₦|€|£|₹|R\$|R|₱|Rp|₺|MX\$|CA\$|A\$)?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)$/;

export interface RecipientLine { recipient: string; usd: string; /** Your own note, kept in the browser only: never sent or hashed. */ label?: string }

/** "address, 500" or "address 500" per line, optionally followed by "# label". A comma that isn't a thousands separator is an error, never ignored. */
export function parseRecipients(text: string): { lines: RecipientLine[]; errors: string[] } {
  const lines: RecipientLine[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const hash = raw.indexOf("#");
    const t = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
    const label = hash >= 0 ? raw.slice(hash + 1).trim() : "";
    if (!t) return;
    const m = /^([1-9A-HJ-NP-Za-km-z]{32,44})[\s,;]+(\S+)$/.exec(t);
    if (!m) { errors.push(`Line ${i + 1}: expected "wallet address, amount"`); return; }
    const a = AMOUNT.exec(m[2]);
    if (!a) { errors.push(`Line ${i + 1}: "${m[2]}" is not an amount. Use digits with a dot for cents, like 1200.50`); return; }
    lines.push({ recipient: m[1], usd: a[1].replace(/,/g, ""), ...(label ? { label } : {}) });
  });
  return { lines, errors };
}

/** Split CSV text into rows of fields, honouring quotes ("a, b" and doubled "" inside quotes). */
export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { f += '"'; i++; }
      else if (c === '"') q = false;
      else f += c;
    } else if (c === '"') q = true;
    else if (c === "," || c === ";" || c === "\t") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

/**
 * Read an uploaded recipients file: address, amount, optional label per row, an optional header row.
 * Returns the lines in the paste format (so the list stays editable) and an error for every bad row.
 */
export function parseRecipientsCsv(text: string): { text: string; count: number; errors: string[] } {
  const out: string[] = [];
  const errors: string[] = [];
  csvRows(text.replace(/^\uFEFF/, "")).forEach((cells, i) => {
    const [addr = "", amount = "", ...rest] = cells.map((c) => c.trim());
    if (!addr && !amount) return;
    if (i === 0 && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr) && /address|wallet|recipient/i.test(addr)) return; // header
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) { errors.push(`Row ${i + 1}: "${addr.slice(0, 50)}" is not a Solana address`); return; }
    const a = AMOUNT.exec(amount);
    if (!a) { errors.push(`Row ${i + 1}: "${amount.slice(0, 30)}" is not an amount`); return; }
    const label = rest.join(" ").replace(/[#\r\n]/g, " ").trim().slice(0, 80);
    out.push(`${addr}, ${a[1].replace(/,/g, "")}${label ? ` # ${label}` : ""}`);
  });
  return { text: out.join("\n"), count: out.length, errors };
}
