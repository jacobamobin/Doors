import { briefingFor, loadGraph, listPasses } from '@rooms/core';
import { bad, checkSession, isDemo } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * -> Graph (already filtered: no hidden people, none under 0.6 confidence)
 * Additive, demo mode only (?demo=1): samplePasses = the owner's StreetPass SAMPLE passes whose person is not in the graph (people are never merged on a name, so
 * e.g. the sample "Omid Torabi" is his own row, not the graph's "Omid Latifi"): [{ personId, name, photoUrl, role, eventId, eventName, placeName,
 * lat, lng, firstAt, lastAt, minutes, count, sample: true }]. The map can frame a StreetPass answer's person from here (lat/lng or eventId).
 * They are not added to people, so sample data never changes doors, routes or other answers.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  try {
    const g = await loadGraph(id);
    // the map is being drawn: have the companion's briefing ready by the time it is asked for
    void briefingFor(id).catch(() => null);
    const sample = g.meId && isDemo(req) ? (await listPasses({ visitor: '', personId: g.meId }, { demo: true }).catch(() => [])).filter((p) => p.demo && !g.people[p.personId]) : [];
    const samplePasses = sample.map((p) => ({ personId: p.personId, name: p.name, photoUrl: p.photoUrl, role: p.role, eventId: p.eventId, eventName: p.eventName, placeName: p.placeName,
      lat: p.lat, lng: p.lng, firstAt: p.firstAt, lastAt: p.lastAt, minutes: p.minutes, count: p.count, sample: true }));
    return Response.json(samplePasses.length ? { ...g, samplePasses } : g);
  } catch (e) {
    console.error('graph failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
