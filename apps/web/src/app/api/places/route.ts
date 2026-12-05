import { listPois } from '@rooms/core';
import { bad } from '../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/places?bbox=west,south,east,north&zoom=14&category=company,coworking&limit=400
 *   zoom < 15 -> { mode: 'clusters', clusters: [{ lat, lng, n, byGroup: { company: n, ... } }], attribution }   (precomputed grid, 3 levels by zoom)
 *   zoom >= 15 (or missing) -> { mode: 'points', total, points: Poi[], attribution }  at most 400, ranked: linked people, then sponsor, then confidence
 *   Poi = { id, name, group, category, lat, lng, address|null, website|null, companyId|null, peopleCount, sponsor: boolean, confidence|null, source: 'overture'|'osm' }
 *   group is one of company | coworking | school | food | venue | other. companyId links to GET /api/companies/:id.
 */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const zoom = Number(u.searchParams.get('zoom'));
  const r = await listPois({ bbox: u.searchParams.get('bbox') ?? undefined, zoom: Number.isFinite(zoom) && u.searchParams.has('zoom') ? zoom : undefined, category: u.searchParams.get('category') ?? undefined, limit: Number(u.searchParams.get('limit')) || undefined }).catch(() => null);
  if (!r) return bad('Temporarily unavailable', 503);
  return Response.json(r, { headers: { 'Cache-Control': 'public, max-age=60' } });
}
