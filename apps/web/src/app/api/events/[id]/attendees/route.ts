import { listAttendees } from '@rooms/core';
import { bad, UUID } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/events/:id/attendees?limit=50&offset=0&q=text
 *   -> { total, registeredCount: number|null, attendees: { personId, name, handle|null, url|null, role: 'host'|'judge'|'participant'|'guest', source }[] }
 * Hosts and judges first. Built from public pages only: Devpost hosts, judges and project teams, and the guests a Luma host shows publicly.
 * `registeredCount` is the public count the event page shows (Devpost "Participants (N)", Luma guest count); it can exceed `total` because
 * those full lists need a sign-in and are not read. 404 for an unknown event.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return bad('Bad event id');
  const u = new URL(req.url);
  const num = (k: string) => { const v = Number(u.searchParams.get(k)); return Number.isFinite(v) && u.searchParams.has(k) ? v : undefined; };
  const r = await listAttendees(id, { limit: num('limit'), offset: num('offset'), q: u.searchParams.get('q') ?? undefined }).catch(() => 'err' as const);
  if (r === 'err') return bad('Temporarily unavailable', 503);
  if (!r) return bad('Unknown event', 404);
  return Response.json(r, { headers: { 'Cache-Control': 'public, max-age=30' } });
}
