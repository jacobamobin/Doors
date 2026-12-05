import { pickCandidate } from '@rooms/core';

export const dynamic = 'force-dynamic';

/** POST { candidateId } -> { ok: true, personId } */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const b = (await req.json().catch(() => null)) as { candidateId?: unknown } | null;
  if (typeof b?.candidateId !== 'string') return Response.json({ error: 'candidateId required' }, { status: 400 });
  const r = await pickCandidate(id, b.candidateId).catch((e) => ({ error: String(e) }));
  if ('error' in r) return Response.json(r, { status: r.error === 'unknown session' ? 404 : 400 });
  return Response.json({ ok: true, personId: r.personId });
}
