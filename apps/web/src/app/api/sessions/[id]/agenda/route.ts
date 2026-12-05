import { computeAgenda, loadGraph } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/sessions/:id/agenda?limit=40 -> { rows: AgendaRow[] }
 * One ranked list of events (no hackathon/tech/all filter, no now/replay switch needed):
 *   group 'now'   - on right now (yours first),
 *   group 'world' - upcoming events in your graph,
 *   group 'city'  - Toronto tech events in the next 60 days, ranked by relevance to your graph.
 * AgendaRow = { id, name, url|null, startsAt|null, endsAt|null, placeName|null, lat|null, lng|null,
 *               kind: 'hackathon'|'event', group: 'now'|'world'|'city', reason: string, score: number,
 *               ref: {kind:'event', id}|null (set when the event is on the map), area?: string|null }
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  const limit = Math.min(100, Math.max(1, Number(new URL(req.url).searchParams.get('limit')) || 40));
  try {
    const g = await loadGraph(id);
    return Response.json({ rows: await computeAgenda(g, id, Date.now(), limit) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('agenda failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
