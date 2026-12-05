import { briefingFor } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/sessions/:id/briefing -> { lead, doors: Door[], blocks: Block[], chips: {label, ask}[], stats: string|null }
 * What the companion says unprompted once the map is built: the doors this person can open now, found
 * in code from their graph (no model), ranked by reachability then timeliness, 0-6 doors, never padded.
 * Door = { id, title, kind: 'event'|'person'|'company'|'niche'|'pass', why, via?: {personId, name},
 *          tier: 'known'|'oneHop'|'outside', ask, action, ref: {kind, id}, when?: string|null, sample?: boolean, slot }
 * `ask` is the question that opens the door (send it to /api/chat); `action` is its button label.
 * Cached per session for a minute; the chat's "Next door" chips read the same copy.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  try {
    return Response.json(await briefingFor(id), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('briefing failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
