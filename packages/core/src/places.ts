import { fetchPage } from './fetch';
import { placeOf, upsertPlace } from './db';
import { sql } from './sql';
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

const NEAR_KM = 50;
const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const r = (d: number) => (d * Math.PI) / 180, dl = r(b.lat - a.lat), dn = r(b.lng - a.lng);
  const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dn / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
const searchCache = new Map<string, { at: number; places: Place[] }>();

/**
 * Place search: places we already know (names, aliases) answer first and immediately; Photon (OpenStreetMap) is asked only when
 * nothing nearby is known. Results beyond ~50 km of the session are dropped unless nothing is nearby. Max 5, cached for 10 minutes.
 */
export async function searchPlaces(q: string, near: { lat: number; lng: number }): Promise<Place[]> {
  const key = `${q.trim().toLowerCase()}|${near.lat.toFixed(2)}|${near.lng.toFixed(2)}`;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.places;
  const local = await localPlaces(q).catch(() => []);
  const closeLocal = local.filter((p) => km(near, p) <= NEAR_KM);
  let out: Place[];
  if (closeLocal.length) out = closeLocal;
  else {
    const remote = await searchPhoton(q, near).catch(() => []);
    const seen = new Set<string>();
    const all = [...local, ...remote].filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
    const close = all.filter((p) => km(near, p) <= NEAR_KM);
    out = close.length ? close : all;
  }
  out = out.slice(0, 5);
  searchCache.set(key, { at: Date.now(), places: out });
  if (searchCache.size > 500) searchCache.clear();
  return out;
}

async function searchPhoton(q: string, near: { lat: number; lng: number }): Promise<Place[]> {
  const url = `https://photon.komoot.io/api?q=${encodeURIComponent(q)}&limit=5&lat=${near.lat.toFixed(3)}&lon=${near.lng.toFixed(3)}`;
  const page = await fetchPage(url);
  const j = JSON.parse(page.html) as { features?: unknown[] };
  const out: Place[] = [];
  for (const f of j.features ?? []) {
    if (!isStreetLevel(f)) continue; // cities, villages, roads, postcodes and street furniture are not places to go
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

/** OSM values that are not somewhere a person goes to (areas, roads, street furniture). */
export const NON_VENUE_KINDS = new Set(['city', 'town', 'village', 'hamlet', 'suburb', 'neighbourhood', 'district', 'ward', 'political', 'state', 'county', 'country', 'locality', 'postcode', 'borough', 'region', 'administrative',
  'defibrillator', 'bus_stop', 'bench', 'parking', 'parking_space', 'toilets', 'atm', 'waste_basket', 'vending_machine', 'bicycle_parking', 'post_box', 'recycling', 'drinking_water', 'shelter', 'street_lamp',
  'secondary', 'primary', 'tertiary', 'residential', 'unclassified', 'service', 'footway', 'cycleway', 'path', 'trunk', 'motorway', 'living_street', 'pedestrian', 'road', 'street']);
const COARSE = new Set(['city', 'district', 'state', 'county', 'country', 'locality', 'other', 'postcode', 'borough', 'region']);
/** True when a Photon feature is a specific building, street address or named venue (not a city, district or postcode). */
export function isStreetLevel(f: unknown): boolean {
  const p = (f as Raw)?.properties ?? {};
  if (/ \/ | & /.test(String(p.name ?? ''))) return false; // street intersections are not venues
  if (p.housenumber && !NON_VENUE_KINDS.has(String(p.osm_value))) return true;
  if (NON_VENUE_KINDS.has(String(p.osm_value))) return false;
  if (COARSE.has(String(p.type)) || p.type === 'street') return false;
  return p.type === 'house' || ['amenity', 'building', 'office', 'tourism', 'leisure', 'shop', 'education', 'craft', 'historic'].includes(String(p.osm_key));
}

/** Places we already know (companies, venues) whose name or alias starts with the query. */
export async function localPlaces(q: string): Promise<Place[]> {
  const like = `${q.trim().replace(/[%_]/g, '')}%`;
  const rows = await sql()`select * from places where not hidden and merged_into is null and (name ilike ${like} or exists (select 1 from unnest(aliases) a where a ilike ${like})) order by (kind = 'company') desc, name limit 5`;
  return rows.map(placeOf);
}

const GENERIC = new Set(['toronto', 'ontario', 'on', 'canada', 'ca', 'the', 'of', 'and', 'at', 'inc', 'ltd', 'gta', 'downtown', 'north', 'york', 'st', 'street', 'ave', 'avenue', 'rd', 'road', 'w', 'e', 'west', 'east']);
const words = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter((w) => w.length > 1 && !GENERIC.has(w));
/**
 * Whether a Photon feature can stand for the location text (pure). A named feature must carry every distinctive word of the venue part
 * (the text before the first ' - ' or ','), so "Stan HQ - Toronto" never lands on "Stan Cho" (an MPP's office in North York). When the
 * text has a house number, the feature's number must match. Address-only features (no name) pass on the number check alone.
 */
export function featureMatches(text: string, f: unknown): boolean {
  const p = (f as Raw)?.properties ?? {};
  const num = /\b(\d{1,5})\s+[A-Za-z]/.exec(text)?.[1];
  if (num && p.housenumber && String(p.housenumber) !== num) return false;
  const name = String(p.name ?? '').trim();
  if (!name) return true;
  const venue = text.split(/\s+-\s+|,/)[0];
  if (/^\d/.test(venue.trim())) return !num || String(p.housenumber ?? '') === num || words(name).length === 0; // the text is an address
  const want = words(venue), have = new Set(words(name));
  return want.length > 0 && want.every((w) => have.has(w));
}

/** Best-effort location text -> Place. Online and virtual events have no place. A place we already know by name or alias wins. */
export async function geocodeText(text: string, near = { lat: 43.65, lng: -79.38 }): Promise<Place | null> {
  if (/^(online|virtual|remote)\b/i.test(text.trim())) return null;
  const venue = text.split(/\s+-\s+|,/)[0].trim();
  if (venue.length >= 3 && !/^\d/.test(venue)) {
    const [known] = await sql()`select * from places where not hidden and merged_into is null
      and (lower(name) = lower(${venue}) or lower(${venue}) in (select lower(a) from unnest(aliases) a)) order by (kind = 'company') desc limit 1`.catch(() => []);
    if (known) return placeOf(known);
  }
  const url = `https://photon.komoot.io/api?q=${encodeURIComponent(text)}&limit=3&lat=${near.lat.toFixed(3)}&lon=${near.lng.toFixed(3)}`;
  const j = JSON.parse((await fetchPage(url)).html) as { features?: unknown[] };
  for (const f of j.features ?? []) {
    if (!isStreetLevel(f) || !featureMatches(text, f)) continue;
    try { return await upsertPlace(mapPlace(f)); } catch { /* try the next feature */ }
  }
  return null; // no street-level match: leave the event unplaced rather than guess
}
