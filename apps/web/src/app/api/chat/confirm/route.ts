import { performConfirm } from '@rooms/core';
import { allow, bad, checkSession } from '../../_guard';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST { sessionId, action: 'add_event'|'research', payload } -> performs a confirm block.
 *   add_event -> { ok, outcome, kind }      (the user is marked as attending once the event page is read)
 *   research  -> { ok, queued, finished, pages: {url,title}[] }   (waits up to 20 s)
 */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; action?: string; payload?: Record<string, unknown> } | null;
  if (!b || typeof b.action !== 'string' || !['add_event', 'research'].includes(b.action)) return bad('sessionId and action required');
  const err = await checkSession(b.sessionId);
  if (err) return err;
  if (!allow(`confirm:${b.sessionId}`, 10)) return bad('Slow down a little', 429);
  const payload = b.payload && typeof b.payload === 'object' ? b.payload : {};
  if (typeof payload.question === 'string' && payload.question.length > 300) return bad('Question too long');
  try {
    return Response.json(await performConfirm(b.sessionId!, b.action, payload));
  } catch (e) {
    console.error('confirm failed', String(e));
    return Response.json({ ok: false, error: 'Could not do that right now' }, { status: 502 });
  }
}
