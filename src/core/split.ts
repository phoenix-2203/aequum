// How much of each payout can go out in the token before selling it costs more than the limit.

export interface LadderPoint {
  /** Dollar value (at the payout rate) of the token amount quoted, in cents. */
  cents: bigint;
  /** Measured loss when selling that amount, in bps. */
  lossBps: number;
}

/**
 * Largest dollar amount (cents) whose sale stays within `limitBps`, from a ladder of measured quotes.
 * Loss is treated as non-decreasing with size (a bigger sale never costs less), and interpolated
 * linearly between measured points. Above the largest measured size nothing is assumed safe.
 */
export function maxSafeCents(ladder: LadderPoint[], limitBps: number): bigint {
  if (ladder.length === 0) return 0n;
  const pts = [...ladder].sort((a, b) => (a.cents < b.cents ? -1 : a.cents > b.cents ? 1 : 0));
  let running = 0;
  const mono = pts.map((p) => ({ cents: p.cents, lossBps: (running = Math.max(running, p.lossBps)) }));
  if (mono[0].lossBps > limitBps) {
    // Even the smallest measured size is too costly: scale down linearly from zero loss at zero size.
    return (mono[0].cents * BigInt(limitBps)) / BigInt(Math.max(mono[0].lossBps, 1));
  }
  let best = mono[0].cents;
  for (let i = 1; i < mono.length; i++) {
    const a = mono[i - 1], b = mono[i];
    if (b.lossBps <= limitBps) { best = b.cents; continue; }
    // Crosses the limit between a and b.
    const span = b.lossBps - a.lossBps;
    const frac = span === 0 ? 0 : (limitBps - a.lossBps) / span;
    best = a.cents + BigInt(Math.floor(Number(b.cents - a.cents) * frac));
    break;
  }
  return best;
}

/**
 * Sizes to quote: fractions of `cents`, smallest first. Called with the batch total, because recipients
 * who sell on the same day sell into the same pool.
 */
export function ladderSizes(maxLineCents: bigint): bigint[] {
  const fracs = [5n, 10n, 25n, 50n, 100n];
  return [...new Set(fracs.map((f) => (maxLineCents * f) / 100n).filter((c) => c > 0n))];
}

/** Token part of a line: the whole line if safe, else the safe amount rounded down to whole cents. */
export function tokenPartCents(lineCents: bigint, safeCents: bigint): bigint {
  return lineCents <= safeCents ? lineCents : safeCents;
}

/**
 * Share the safe amount across the batch. If the whole batch can be sold within the limit, every line is
 * paid fully in the token; otherwise every line gets the same fraction (safe / total) in the token,
 * rounded down to whole cents, so the token leg of the whole batch stays within the limit.
 */
export function allocate(lineCents: bigint[], safeTotalCents: bigint): bigint[] {
  const total = lineCents.reduce((a, c) => a + c, 0n);
  if (total <= safeTotalCents) return [...lineCents];
  return lineCents.map((c) => (c * safeTotalCents) / total);
}

/**
 * Size the token leg of a batch, shared by the app and the home-page calculator so they always agree.
 * `costAt(cents)` quotes selling that much and returns its exit cost in bps (plus anything the caller keeps).
 * Quotes the batch at five sizes, shares the safe amount pro rata, confirms the whole leg with one more quote
 * and corrects up to three times, because the loss curve between quoted sizes isn't straight.
 */
export async function sizeLeg<Q extends { exitCostBps: number }>(
  lineCents: bigint[], limitBps: number, split: boolean, costAt: (cents: bigint) => Promise<Q>,
): Promise<{ parts: bigint[]; ladder: (LadderPoint & { quote: Q })[]; leg: Q | null }> {
  const total = lineCents.reduce((a, c) => a + c, 0n);
  const ladder: (LadderPoint & { quote: Q })[] = [];
  for (const c of ladderSizes(total)) {
    const q = await costAt(c);
    ladder.push({ cents: c, lossBps: q.exitCostBps, quote: q });
  }
  if (!split) return { parts: [...lineCents], ladder, leg: ladder.at(-1)?.quote ?? null };
  let parts = allocate(lineCents, maxSafeCents(ladder, limitBps));
  const sum = () => parts.reduce((a, c) => a + c, 0n);
  let leg = sum() > 0n ? (sum() === total && ladder.at(-1) ? ladder.at(-1)!.quote : await costAt(sum())) : null;
  for (let tries = 0; leg && leg.exitCostBps > limitBps && tries < 3; tries++) {
    const scale = Math.max(0.5, Math.min(0.9, limitBps / leg.exitCostBps));
    parts = allocate(lineCents, (sum() * BigInt(Math.floor(scale * 1000))) / 1000n);
    leg = sum() > 0n ? await costAt(sum()) : null;
  }
  return { parts, ladder, leg };
}
