import { sessionStatus } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/** -> { status, pending, running, done, dead, ready, settled, pagesRead, sourcesSearched, peopleFound, eventsFound, linksFound }. ready: depth 0-1 jobs done; settled: everything drained. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  try {
    return Response.json(await sessionStatus(id));
  } catch (e) {
    console.error('status failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
