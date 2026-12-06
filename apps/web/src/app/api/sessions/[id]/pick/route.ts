import { pickCandidate, withDbPriority } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/** POST { candidateId } -> { ok: true, personId } */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  const b = (await req.json().catch(() => null)) as { candidateId?: unknown } | null;
  if (typeof b?.candidateId !== 'string' || b.candidateId.length > 200) return bad('candidateId required');
  const candidateId = b.candidateId;
  // A person is waiting on this: its queries go ahead of the swarm's polls and background work for a database slot.
  const r = await withDbPriority(() => pickCandidate(id, candidateId)).catch((e) => { console.error('pick failed', id, String(e)); return { error: 'Could not pick' }; });
  if ('error' in r) return bad(r.error === 'unknown candidate' ? 'Unknown candidate' : 'Could not pick', 400);
  return Response.json({ ok: true, personId: r.personId });
}
