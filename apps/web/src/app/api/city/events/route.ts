import { listCityEvents } from '@rooms/core';
import { bad, UUID } from '../../_guard';

export const dynamic = 'force-dynamic';

// Load the city set when the server starts, so the first request is already warm.
void listCityEvents({}).catch(() => undefined);

/**
 * GET /api/city/events?from=ISO&to=ISO&q=text&sessionId=uuid&bbox=west,south,east,north&category=hackathon,ai&limit=500
 *   bbox keeps events inside the box (events with no coordinates always stay); category is a comma list of tags, any match; limit caps the rows (max 1500).
 *   -> { events: CityEvent[] }  sorted by startsAt, at most 1500. No session is needed; `sessionId` only fills `mine`.
 * CityEvent = { id, name, startsAt, endsAt|null, lat|null, lng|null, placeName|null, url, source: 'luma'|'devpost',
 *               hosts: {name, url|null}[], attendeeCount|null, tags: string[], postCount: number, mine: boolean }
 */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const sessionId = u.searchParams.get('sessionId') ?? undefined;
  if (sessionId && !UUID.test(sessionId)) return bad('Bad sessionId');
  const events = await listCityEvents({ from: u.searchParams.get('from') ?? undefined, to: u.searchParams.get('to') ?? undefined, q: u.searchParams.get('q') ?? undefined, sessionId, bbox: u.searchParams.get('bbox') ?? undefined, category: u.searchParams.get('category') ?? undefined, limit: Number(u.searchParams.get('limit')) || undefined }).catch(() => null);
  if (!events) return bad('Temporarily unavailable', 503);
  return Response.json({ events }, { headers: { 'Cache-Control': 'public, max-age=30' } });
}
