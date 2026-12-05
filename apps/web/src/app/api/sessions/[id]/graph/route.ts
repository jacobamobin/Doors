import { loadGraph } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/** -> Graph (already filtered: no hidden people, none under 0.6 confidence) */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  try {
    return Response.json(await loadGraph(id));
  } catch (e) {
    console.error('graph failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
