import { getCandidates, withDbPriority } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/** -> { status: 'pending' | 'ready', candidates: Candidate[], stillLooking?: true } (stillLooking: a lookup is still running and the 12 s cap has not passed; candidates with personId are people we already hold, listed first) */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  const r = await withDbPriority(() => getCandidates(id)).catch(() => null);
  return r ? Response.json(r) : bad('Temporarily unavailable', 503);
}
