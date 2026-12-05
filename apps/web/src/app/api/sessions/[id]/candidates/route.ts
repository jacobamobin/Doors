import { getCandidates } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/** -> { status: 'pending' | 'ready', candidates: Candidate[] } */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  const r = await getCandidates(id).catch(() => null);
  return r ? Response.json(r) : bad('Temporarily unavailable', 503);
}
