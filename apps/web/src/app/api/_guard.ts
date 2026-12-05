import { getSession } from '@rooms/core';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const bad = (msg = 'Bad request', status = 400) => Response.json({ error: msg }, { status });

/** Validates a session id and that the session exists. Returns null when fine, else the error Response to send. */
export async function checkSession(id: unknown): Promise<Response | null> {
  if (typeof id !== 'string' || !UUID.test(id)) return bad('Invalid session id', 400);
  try {
    return (await getSession(id)) ? null : bad('Unknown session', 404);
  } catch {
    return bad('Temporarily unavailable', 503);
  }
}

const hits = new Map<string, number[]>();
/** Simple per-key sliding-window limit (in memory). Returns true when the call is allowed. */
export function allow(key: string, limit = 20, windowMs = 5 * 60_000): boolean {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= limit) { hits.set(key, list); return false; }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) for (const k of hits.keys()) { hits.delete(k); if (hits.size < 2500) break; }
  return true;
}
