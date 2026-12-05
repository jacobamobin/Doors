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

/** Demo mode (?demo=1): on the API URL, in the body (demo: true), or on the page that made the call (same-origin Referer). Only shows sample data. */
export function isDemo(req: Request, body?: { demo?: unknown } | null): boolean {
  if (body?.demo === true) return true;
  try { if (new URL(req.url).searchParams.get('demo') === '1') return true; } catch { /* no url */ }
  try { const r = req.headers.get('referer'); return !!r && new URL(r).searchParams.get('demo') === '1'; } catch { return false; }
}

/**
 * Dev-only: the StreetPass test token. Only when ROOMS_TEST_TOKEN is set on the server and the request sends the same value in the
 * x-rooms-test-token header. It lets test sessions record pings and set a fake position. Without the env var it is never on.
 */
export function hasTestToken(req: Request): boolean {
  const want = process.env.ROOMS_TEST_TOKEN;
  return !!want && want.length >= 16 && req.headers.get('x-rooms-test-token') === want;
}
