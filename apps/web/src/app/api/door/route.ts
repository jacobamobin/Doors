import { PgJobStore, computeDoor, enqueue, loadGraph, type NodeRef } from '@rooms/core';

export const dynamic = 'force-dynamic';

/**
 * POST { sessionId, target: {kind, id} } ->
 *   { target, known: Row[], oneHop: Row[], outside: Row[], researching: boolean }
 *   Row = { personId, via, evidence: {text, sourceUrl}[], score, person: Person, viaPerson: Person | null }
 * For a place target a place_research job is queued so later calls may return more rows.
 */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; target?: NodeRef } | null;
  if (!b?.sessionId || !b.target?.id || !['person', 'event', 'place'].includes(b.target.kind)) return Response.json({ error: 'sessionId and target required' }, { status: 400 });
  let researching = false;
  if (b.target.kind === 'place') {
    const out = await enqueue(new PgJobStore(), b.sessionId, { kind: 'place_research', key: b.target.id, payload: { placeId: b.target.id } }, 0).catch(() => 'capped');
    researching = out === 'queued' || out === 'attached';
  }
  const g = await loadGraph(b.sessionId).catch(() => null);
  if (!g) return Response.json({ error: 'unknown session' }, { status: 404 });
  const d = computeDoor(g, b.target);
  const dress = (rows: typeof d.known) => rows.map((r) => ({ ...r, person: g.people[r.personId], viaPerson: r.via ? g.people[r.via] ?? null : null }));
  return Response.json({ target: b.target, known: dress(d.known), oneHop: dress(d.oneHop), outside: dress(d.outside), researching });
}
