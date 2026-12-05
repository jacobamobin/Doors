import { performConfirm } from '@rooms/core';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST { sessionId, action: 'add_event'|'research', payload } -> performs a confirm block.
 *   add_event -> { ok, outcome, kind }      (the user is marked as attending once the event page is read)
 *   research  -> { ok, queued, finished, pages: {url,title}[] }   (waits up to 20 s)
 */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; action?: string; payload?: Record<string, unknown> } | null;
  if (!b?.sessionId || !b.action) return Response.json({ error: 'sessionId and action required' }, { status: 400 });
  try {
    return Response.json(await performConfirm(b.sessionId, b.action, b.payload ?? {}));
  } catch (e) {
    return Response.json({ ok: false, error: String(e) }, { status: 502 });
  }
}
