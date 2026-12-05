import { computeDoor, loadGraph, nearbyPlaces, type Place } from '@rooms/core';

export const dynamic = 'force-dynamic';

/**
 * POST { sessionId, bounds: {south,west,north,east} } -> { places: (Place & { pathCount: number })[] }
 * OpenStreetMap places in view (max 20) plus every place already in the session graph inside the bounds.
 * pathCount = number of door rows (all tiers) for that place; 0 is allowed.
 */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; bounds?: { south: number; west: number; north: number; east: number } } | null;
  const bd = b?.bounds;
  if (!b?.sessionId || !bd || ![bd.south, bd.west, bd.north, bd.east].every(Number.isFinite)) return Response.json({ error: 'sessionId and bounds required' }, { status: 400 });
  const g = await loadGraph(b.sessionId).catch(() => null);
  if (!g) return Response.json({ error: 'unknown session' }, { status: 404 });
  const inside = (p: { lat: number; lng: number }) => p.lat >= bd.south && p.lat <= bd.north && p.lng >= bd.west && p.lng <= bd.east;
  let remote: Place[] = [];
  try { remote = await nearbyPlaces(bd); } catch { /* Overpass is best effort */ }
  const all = new Map<string, Place>();
  for (const p of [...Object.values(g.places).filter(inside), ...remote]) all.set(p.id, p);
  const places = [...all.values()].map((p) => {
    const d = computeDoor(g, { kind: 'place', id: p.id });
    return { ...p, pathCount: d.known.length + d.oneHop.length + d.outside.length };
  }).sort((x, y) => y.pathCount - x.pathCount);
  return Response.json({ places });
}
