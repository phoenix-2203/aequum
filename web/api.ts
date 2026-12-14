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

/** "address, 500" or "address 500" per line. */
export function parseRecipients(text: string): { lines: { recipient: string; usd: string }[]; errors: string[] } {
  const lines: { recipient: string; usd: string }[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const t = raw.trim();
    if (!t || t.startsWith("#")) return;
    const m = /^([1-9A-HJ-NP-Za-km-z]{32,44})[\s,;]+\$?([\d.,]+)$/.exec(t);
    if (!m) { errors.push(`Line ${i + 1}: expected "wallet address, dollar amount"`); return; }
    lines.push({ recipient: m[1], usd: m[2].replace(/,/g, "") });
  });
  return { lines, errors };
}
