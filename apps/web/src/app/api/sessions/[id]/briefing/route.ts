import { agentTotals, briefingFor } from '@rooms/core';
import { bad, checkSession, isDemo } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/sessions/:id/briefing (always HTTP 200 for a known session)
 *   not ready yet -> { ready: false, settled: false }   keep showing "Finding your doors"; ask again when the
 *                    session stream's status says ready (and again when it says settled)
 *   ready         -> { ready: true, settled, lead, doors: Door[], blocks: Block[], chips: {label, ask}[], stats: string|null }
 * The doors this person can open now, found in code from their graph (no model), ranked by reachability then
 * timeliness, 0-6 doors, never padded.
 * Door = { id, title, kind: 'event'|'person'|'company'|'niche'|'pass', why, via?: {personId, name},
 *          tier: 'known'|'oneHop'|'outside'|'met', ask, action, ref: {kind, id}, when?: string|null, sample?: boolean, slot }
 * tier 'met' is a real StreetPass pass (label "You met"); sample passes appear only with ?demo=1 and only when there is no real one. `ask` is the question that opens the door (send it to /api/chat).
 * `stats` is written from the same totals as GET /swarm. Recomputed whenever the swarm moves (an agent finishes,
 * the swarm settles); never computed before ready. The chat's "Next door" chips read the latest copy.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  try {
    // revision (additive) grows whenever a GPU agent writes for this session: new verified ties can add doors or change tiers.
    const [b, t] = await Promise.all([briefingFor(id, undefined, isDemo(req)), agentTotals(id).catch(() => null)]);
    return Response.json({ ...b, revision: t?.revision ?? 0 }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('briefing failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
