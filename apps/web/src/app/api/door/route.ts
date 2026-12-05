import { PgJobStore, buildDoorResponse, companyDoor, enqueue, inGraph, loadGraph, type NodeRef } from '@rooms/core';
import { allow, bad, checkSession, UUID } from '../_guard';

export const dynamic = 'force-dynamic';

/**
 * POST { sessionId, target: {kind, id} } ->
 *   DoorResponse (packages/core/src/blocks.ts): { target, known: Row[], oneHop: Row[], outside: Row[], researching: boolean }
 *   Row = { personId, via, evidence: {text, sourceUrl}[], score, person: Person, viaPerson: Person | null }
 * 400 for a bad body, 404 for an unknown session or a target that is not in that session's graph. For a place target a place_research job is queued. A {kind:'company'} target (a company id from /api/companies) is answered from the companies layer in the same shape.
 */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; target?: NodeRef } | null;
  const t = b?.target;
  if (!t || typeof t.id !== 'string' || !UUID.test(t.id) || !['person', 'event', 'place', 'company'].includes(t.kind)) return bad('sessionId and target required');
  const err = await checkSession(b?.sessionId);
  if (err) return err;
  if (!allow(`door:${b!.sessionId}`, 60)) return bad('Slow down a little', 429);
  if (t.kind === 'company') {
    const d = await companyDoor(b!.sessionId!, t.id).catch(() => null);
    return d ? Response.json(d) : bad('Unknown target', 404);
  }
  const g = await loadGraph(b!.sessionId!).catch(() => null);
  if (!g) return bad('Temporarily unavailable', 503);
  if (!inGraph(g, t)) return bad('Unknown target', 404);
  let researching = false;
  if (t.kind === 'place') {
    const out = await enqueue(new PgJobStore(), b!.sessionId!, { kind: 'place_research', key: t.id, payload: { placeId: t.id } }, 0).catch(() => 'capped');
    researching = out === 'queued' || out === 'attached';
  }
  return Response.json(buildDoorResponse(g, t, researching));
}
