/**
 * OpenStreetMap area fetch for the world: building footprints (with heights), water and parks,
 * in local metres round an origin. Server-side only (route handler and the pre-warm script).
 */
import { toLocal, type LatLng } from './projection';

/** Compact area: every ring/polyline is a flat [x0,z0,x1,z1,…] array in decimetres. */
export interface CompactArea {
  v: 1;
  origin: LatLng;
  radius: number;
  /** [heightDm, baseDm, ...ring] */
  b: number[][];
  water: number[][];
  shore: number[][];
  parks: number[][];
  /** Points known to be open water (local metres), used to flood-fill the lake between shore lines. */
  seeds: [number, number][];
}

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

interface OsmEl {
  type: 'way' | 'relation';
  id: number;
  tags?: Record<string, string>;
  geometry?: { lat: number; lon: number }[];
  members?: { type: string; role: string; geometry?: { lat: number; lon: number }[] }[];
}

async function overpass(query: string): Promise<OsmEl[]> {
  let lastErr: unknown = null;
  for (let round = 0; round < 2; round++) {
    for (const url of ENDPOINTS) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'rooms-world/0.1' },
          body: 'data=' + encodeURIComponent(query),
          signal: AbortSignal.timeout(90_000),
        });
        const text = await res.text();
        if (!res.ok || text[0] !== '{') throw new Error(`overpass ${res.status} from ${url}`);
        return (JSON.parse(text) as { elements: OsmEl[] }).elements;
      } catch (e) {
        lastErr = e;
      }
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw lastErr instanceof Error ? lastErr : new Error('overpass failed');
}

function num(v: string | undefined): number | null {
  if (!v) return null;
  const m = v.replace(',', '.').match(/-?\d+(\.\d+)?/);
  if (!m) return null;
  let n = parseFloat(m[0]);
  if (/ft|'/.test(v)) n *= 0.3048;
  return Number.isFinite(n) ? n : null;
}

function heightOf(t: Record<string, string>): { h: number; base: number } {
  const levels = num(t['building:levels']);
  const minLevel = num(t['building:min_level']);
  let h = num(t.height) ?? (levels != null ? levels * 3.4 + 1.5 : null);
  if (h == null) {
    const kind = t.building ?? t['building:part'] ?? 'yes';
    h = /house|garage|shed|hut|kiosk|roof/.test(kind) ? 6 : /retail|commercial/.test(kind) ? 11 : 9;
  }
  const base = num(t.min_height) ?? (minLevel != null ? minLevel * 3.4 : 0);
  return { h: Math.max(h, base + 2), base };
}

function ringLocal(origin: LatLng, g: { lat: number; lon: number }[]): number[] {
  const out: number[] = [];
  let px = NaN, pz = NaN;
  for (const p of g) {
    const l = toLocal(origin, { lat: p.lat, lng: p.lon });
    const x = Math.round(l.x * 10), z = Math.round(l.z * 10);
    if (x === px && z === pz) continue;
    out.push(x, z);
    px = x; pz = z;
  }
  // drop the closing duplicate
  if (out.length >= 4 && out[0] === out[out.length - 2] && out[1] === out[out.length - 1]) out.length -= 2;
  return out;
}

function centroid(r: number[]): [number, number] {
  let x = 0, z = 0;
  const n = r.length / 2;
  for (let i = 0; i < r.length; i += 2) { x += r[i]; z += r[i + 1]; }
  return [x / n, z / n];
}

function inside(r: number[], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i], zi = r[i + 1], xj = r[j], zj = r[j + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

function bbox(origin: LatLng, radius: number): string {
  const dLat = radius / 111320;
  const dLng = radius / (111320 * Math.cos((origin.lat * Math.PI) / 180));
  return `${(origin.lat - dLat).toFixed(5)},${(origin.lng - dLng).toFixed(5)},${(origin.lat + dLat).toFixed(5)},${(origin.lng + dLng).toFixed(5)}`;
}

export async function fetchArea(origin: LatLng, radius = 1600): Promise<CompactArea> {
  const bb = bbox(origin, radius);
  const bldg = await overpass(
    `[out:json][timeout:120];(way["building"](${bb});relation["building"](${bb});way["building:part"](${bb}););out geom qt;`,
  );
  let ground: OsmEl[] = [];
  try {
    ground = await overpass(
      `[out:json][timeout:120];(way["natural"="water"](${bb});relation["natural"="water"](${bb});way["leisure"="park"](${bb});way["landuse"="grass"](${bb}););out geom qt;` +
        `relation["natural"="water"]["name"~"Lake"](${bb});way(r)(${bb});out geom qt;`,
    );
  } catch {
    /* ground layers are decoration; buildings are enough */
  }

  const parts: { r: number[]; h: number; base: number }[] = [];
  const shells: { r: number[]; h: number; base: number; explicit: boolean }[] = [];
  for (const el of bldg) {
    const t = el.tags ?? {};
    const rings: number[][] = [];
    if (el.type === 'way' && el.geometry) rings.push(ringLocal(origin, el.geometry));
    if (el.type === 'relation')
      for (const m of el.members ?? []) if (m.role === 'outer' && m.geometry) rings.push(ringLocal(origin, m.geometry));
    const { h, base } = heightOf(t);
    for (const r of rings) {
      if (r.length < 6) continue;
      if (t['building:part']) parts.push({ r, h, base });
      else shells.push({ r, h, base, explicit: t.height != null || t['building:levels'] != null });
    }
  }
  // A building whose parts are mapped is drawn from its parts (they carry the real heights).
  const kept = shells.filter((s) => s.explicit || !parts.some((p) => { const [cx, cz] = centroid(p.r); return inside(s.r, cx, cz); }));
  const all = [...kept, ...parts];
  const r10 = radius * 10;
  const b = all
    .filter(({ r }) => { const [cx, cz] = centroid(r); return Math.hypot(cx, cz) < r10; })
    .map(({ r, h, base }) => [Math.round(h * 10), Math.round(base * 10), ...r]);

  const water: number[][] = [], shore: number[][] = [], parks: number[][] = [];
  const seen = new Set<number>();
  for (const el of ground) {
    if (seen.has(el.id * 3 + (el.type === 'way' ? 1 : 2))) continue;
    seen.add(el.id * 3 + (el.type === 'way' ? 1 : 2));
    const t = el.tags ?? {};
    if (el.type === 'way' && el.geometry) {
      const r = ringLocal(origin, el.geometry);
      if (r.length < 4) continue;
      if (t.natural === 'water') water.push(r);
      else if (t.leisure === 'park' || t.landuse === 'grass') parks.push(r);
      else shore.push(r); // member ways of a lake relation
    } else if (el.type === 'relation' && t.natural === 'water' && !/Lake/.test(t.name ?? '')) {
      for (const m of el.members ?? []) if (m.role === 'outer' && m.geometry) water.push(ringLocal(origin, m.geometry));
    }
  }
  return { v: 1, origin, radius, b, water, shore, parks, seeds: [] };
}
