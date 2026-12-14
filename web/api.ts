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

export function buildSheet(body: { payer: string; mint: string; rule: Rule; exitLimitBps: number; split: boolean; lines: { recipient: string; usd: string }[]; vesting?: { cliffDays: number; durationDays: number; frequencyDays: number } | null }) {
  return call<BuildResult>("/api/sheet", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

export function receipt(sig: string) {
  return call<Receipt>(`/api/receipt/${sig}`);
}

/** A dollar amount as people type it: 1200, 1200.50, $1,200.50. Commas only as thousands groups. */
const AMOUNT = /^\$?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)$/;

/** "address, 500" or "address 500" per line. A comma that isn't a thousands separator is an error, never ignored. */
export function parseRecipients(text: string): { lines: { recipient: string; usd: string }[]; errors: string[] } {
  const lines: { recipient: string; usd: string }[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const t = raw.trim();
    if (!t || t.startsWith("#")) return;
    const m = /^([1-9A-HJ-NP-Za-km-z]{32,44})[\s,;]+(\S+)$/.exec(t);
    if (!m) { errors.push(`Line ${i + 1}: expected "wallet address, dollar amount"`); return; }
    const a = AMOUNT.exec(m[2]);
    if (!a) { errors.push(`Line ${i + 1}: "${m[2]}" is not a dollar amount. Use digits with a dot for cents, like 1200.50`); return; }
    lines.push({ recipient: m[1], usd: a[1].replace(/,/g, "") });
  });
  return { lines, errors };
}
