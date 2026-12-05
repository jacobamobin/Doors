import { searchPlaces } from '@rooms/core';

export const dynamic = 'force-dynamic';

/** GET ?q=&lat=&lng= -> { places: Place[] } (max 5, saved to the database) */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const q = (u.searchParams.get('q') ?? '').trim();
  if (q.length < 2) return Response.json({ places: [] });
  const lat = Number(u.searchParams.get('lat') ?? 43.6435), lng = Number(u.searchParams.get('lng') ?? -79.369);
  try {
    return Response.json({ places: await searchPlaces(q, { lat: Number.isFinite(lat) ? lat : 43.6435, lng: Number.isFinite(lng) ? lng : -79.369 }) });
  } catch (e) {
    return Response.json({ places: [], error: String(e) }, { status: 502 });
  }
}
