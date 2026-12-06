/**
 * When each launch page appears: a batch is spread evenly from the moment it arrives to the end of the
 * stream (or, for a burst that arrives late, over the next 1.2 s). A new batch starts at once rather than
 * after the previous batch's slot, so pages that have arrived are never hidden behind a waiting line.
 * litAt is when the last one is in.
 */
const pacing = { t0: 0, at: new Map<string, number>(), last: 0 };

export function paced(t0: number, ids: string[], now: number, streamMs: number): { at: Map<string, number>; litAt: number } {
  if (pacing.t0 !== t0) { pacing.t0 = t0; pacing.at = new Map(); pacing.last = t0 + 250; }
  const fresh = ids.filter((id) => !pacing.at.has(id));
  if (fresh.length) {
    const from = Math.max(now, t0 + 250);
    const end = Math.max(t0 + streamMs, from + 1200);
    const gap = (end - from) / fresh.length;
    fresh.forEach((id, i) => pacing.at.set(id, from + i * gap));
    pacing.last = Math.max(pacing.last, end);
  }
  return { at: pacing.at, litAt: Math.max(t0 + streamMs, pacing.last) };
}
