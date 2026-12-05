import { eventDetails } from '@rooms/core';
import { bad, UUID } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/events/:id/details?limit=60&offset=0
 *   -> { event: { id, name, url, startsAt, endsAt, allDay, placeName, lat|null, lng|null, registered|null, coverUrl|null },
 *        sponsors: { name, tier|null, url|null }[], judges: { personId|null, name, title|null }[], tracks: { name, prize|null }[],
 *        winners: { projectId, name, prize }[],
 *        projects: { id, name, tagline|null, url, builtWith: string[], team: { personId, name }[], prizes: string[] }[],   (winners first, then by name; paged by limit/offset)
 *        stats: { projects, people, registered|null } }
 * Public Devpost data only. Coordinates are null when the hackathon states no public venue. 404 for an unknown event.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return bad('Bad event id');
  const u = new URL(req.url);
  const num = (k: string) => { const v = Number(u.searchParams.get(k)); return Number.isFinite(v) && u.searchParams.has(k) ? v : undefined; };
  const r = await eventDetails(id, { projectLimit: num('limit'), projectOffset: num('offset') }).catch(() => 'err' as const);
  if (r === 'err') return bad('Temporarily unavailable', 503);
  if (!r) return bad('Unknown event', 404);
  return Response.json(r, { headers: { 'Cache-Control': 'public, max-age=60' } });
}
