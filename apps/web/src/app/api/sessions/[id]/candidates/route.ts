import { getCandidates } from '@rooms/core';

export const dynamic = 'force-dynamic';

/** -> { status: 'pending' | 'ready', candidates: Candidate[] } */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await getCandidates(id).catch(() => null);
  if (!r) return Response.json({ error: 'unknown session' }, { status: 404 });
  return Response.json(r);
}
