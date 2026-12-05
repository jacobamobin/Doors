import { pickCandidate } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/** POST { candidateId } -> { ok: true, personId } */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  const b = (await req.json().catch(() => null)) as { candidateId?: unknown } | null;
  if (typeof b?.candidateId !== 'string' || b.candidateId.length > 200) return bad('candidateId required');
  const r = await pickCandidate(id, b.candidateId).catch(() => ({ error: 'Could not pick' }));
  if ('error' in r) return bad(r.error === 'unknown candidate' ? 'Unknown candidate' : 'Could not pick', 400);
  return Response.json({ ok: true, personId: r.personId });
}
