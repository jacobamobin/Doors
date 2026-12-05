import { fetchPage } from './fetch';
import { upsertPlace } from './db';
import type { Place } from './types';

type Raw = {
  geometry?: { coordinates?: [number, number] };
  properties?: Record<string, string | number | undefined>;
};

const OSM_TYPE: Record<string, string> = { N: 'node', W: 'way', R: 'relation' };

/** Maps one Photon (GeoJSON) feature to a Place. Throws when it has no location. */
export function mapPlace(raw: unknown): Omit<Place, 'id'> {
  const f = raw as Raw;
  const c = f?.geometry?.coordinates;
  if (!Array.isArray(c) || typeof c[0] !== 'number' || typeof c[1] !== 'number') throw new Error('place has no location');
  const p = f.properties ?? {};
  const name = String(p.name ?? [p.housenumber, p.street].filter(Boolean).join(' ')).trim();
  if (!name) throw new Error('place has no name');
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  const address = [street, p.city, p.state, p.postcode, p.country].filter(Boolean).join(', ') || null;
  const type = OSM_TYPE[String(p.osm_type)] ?? null;
  return {
    name, kind: String(p.osm_value ?? p.osm_key ?? 'place'), address, lat: c[1], lng: c[0], photoUrl: null,
    externalId: type && p.osm_id ? `osm:${type}/${p.osm_id}` : null,
  };
}

/** Photon text search (OpenStreetMap), max 5, upserted. */
export async function searchPlaces(q: string, near: { lat: number; lng: number }): Promise<Place[]> {
  const url = `https://photon.komoot.io/api?q=${encodeURIComponent(q)}&limit=5&lat=${near.lat.toFixed(3)}&lon=${near.lng.toFixed(3)}`;
  const page = await fetchPage(url);
  const j = JSON.parse(page.html) as { features?: unknown[] };
  const out: Place[] = [];
  for (const f of j.features ?? []) {
    try { out.push(await upsertPlace(mapPlace(f))); } catch { /* skip features without a location */ }
  }
  return out;
}

/** Overpass: named amenities, offices, venues and shops in the box. Max 20, upserted. */
export async function nearbyPlaces(b: { south: number; west: number; north: number; east: number }): Promise<Place[]> {
  const bb = [b.south, b.west, b.north, b.east].map((n) => n.toFixed(4)).join(',');
  const query = `[out:json][timeout:20];(nwr["name"]["amenity"~"^(cafe|restaurant|bar|pub|theatre|cinema|arts_centre|community_centre|university|college|coworking_space|events_venue|nightclub)$"](${bb});nwr["name"]["office"](${bb});nwr["name"]["tourism"~"^(museum|gallery|attraction)$"](${bb}););out center 20;`;
  const page = await fetchPage(`https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`);
  const j = JSON.parse(page.html) as { elements?: { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[] };
  const out: Place[] = [];
  for (const e of (j.elements ?? []).slice(0, 20)) {
    const lat = e.lat ?? e.center?.lat, lng = e.lon ?? e.center?.lon, t = e.tags ?? {};
    if (lat == null || lng == null || !t.name) continue;
    const address = [t['addr:housenumber'], t['addr:street'], t['addr:city']].filter(Boolean).join(' ') || null;
    out.push(await upsertPlace({ name: t.name, kind: t.amenity ?? t.office ?? t.tourism ?? 'place', address, lat, lng, photoUrl: null, externalId: `osm:${e.type}/${e.id}` }));
  }
  return out;
}

/** Best-effort location text -> Place. Online and virtual events have no place. */
export async function geocodeText(text: string, near = { lat: 43.65, lng: -79.38 }): Promise<Place | null> {
  if (/^(online|virtual|remote)\b/i.test(text.trim())) return null;
  return (await searchPlaces(text, near))[0] ?? null;
}
