import { listCompanies } from '@rooms/core';
import { bad, UUID } from '../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/companies?bbox=west,south,east,north&q=text&limit=400&sessionId=uuid
 *   -> { companies: [{ id, name, lat, lng, area|null, tags: string[], peopleCount, knownCount, sponsorOf: string[], url|null, logoUrl|null }] }
 *   Only companies with a place on the map; ranked by linked people, then sponsorships. knownCount (people there you know) needs sessionId, else 0.
 */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const sessionId = u.searchParams.get('sessionId') ?? undefined;
  if (sessionId && !UUID.test(sessionId)) return bad('Bad sessionId');
  const companies = await listCompanies({ bbox: u.searchParams.get('bbox') ?? undefined, q: u.searchParams.get('q') ?? undefined, limit: Number(u.searchParams.get('limit')) || undefined, sessionId }).catch(() => null);
  if (!companies) return bad('Temporarily unavailable', 503);
  return Response.json({ companies }, { headers: { 'Cache-Control': sessionId ? 'private, no-store' : 'public, max-age=60' } });
}
