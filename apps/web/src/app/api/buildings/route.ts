import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fetchArea, type CompactArea } from '@/world/osm';
import { STAN_HQ, toLocal, type LatLng } from '@/world/projection';

export const runtime = 'nodejs';

/** ~500 m grid cells: requests inside one cell share one Overpass fetch. */
const CELL = 0.0045;
const memory = new Map<string, Promise<CompactArea>>();
const CACHE_DIR = path.join(process.cwd(), '.cache', 'buildings');

async function staticArea(): Promise<CompactArea> {
  return JSON.parse(await readFile(path.join(process.cwd(), 'public', 'buildings', 'stan-hq.json'), 'utf8'));
}

async function areaFor(p: LatLng): Promise<CompactArea> {
  const near = Math.hypot(toLocal(STAN_HQ, p).x, toLocal(STAN_HQ, p).z) < 600;
  if (near) return staticArea();
  const cell = { lat: Math.round(p.lat / CELL) * CELL, lng: Math.round(p.lng / CELL) * CELL };
  const key = `${cell.lat.toFixed(4)}_${cell.lng.toFixed(4)}`;
  let pending = memory.get(key);
  if (!pending) {
    pending = (async () => {
      const file = path.join(CACHE_DIR, key + '.json');
      try {
        return JSON.parse(await readFile(file, 'utf8')) as CompactArea;
      } catch {
        const area = await fetchArea(cell, 1600);
        await mkdir(CACHE_DIR, { recursive: true }).catch(() => {});
        await writeFile(file, JSON.stringify(area)).catch(() => {});
        return area;
      }
    })();
    pending.catch(() => memory.delete(key));
    memory.set(key, pending);
  }
  return pending;
}

/** Re-express an area's decimetre coordinates in metres round a new origin. */
function shift(area: CompactArea, origin: LatLng) {
  const o = toLocal(origin, area.origin);
  const ring = (r: number[]): [number, number][] => {
    const out: [number, number][] = [];
    for (let i = 0; i < r.length; i += 2) out.push([r[i] / 10 + o.x, r[i + 1] / 10 + o.z]);
    return out;
  };
  return { ring, offset: o };
}

export async function GET(req: Request) {
  const u = new URL(req.url);
  const lat = Number(u.searchParams.get('lat'));
  const lng = Number(u.searchParams.get('lng'));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 85 || Math.abs(lng) > 180)
    return Response.json({ error: 'lat and lng are required' }, { status: 400 });
  const origin = { lat, lng };
  let area: CompactArea;
  try {
    area = await areaFor(origin);
  } catch {
    return Response.json({ error: 'map data unavailable' }, { status: 502 });
  }
  const headers = { 'cache-control': 'public, max-age=86400' };
  // `?with=ground` returns the compact area (buildings, water, parks) re-centred on the request.
  if (u.searchParams.get('with') === 'ground') {
    const o = toLocal(origin, area.origin);
    return Response.json({ ...area, origin: area.origin, offset: [o.x, o.z] }, { headers });
  }
  const { ring } = shift(area, origin);
  const out = area.b.map(([h, base, ...r]) => ({ footprint: ring(r), height: h / 10, base: base / 10 }));
  return Response.json(out, { headers });
}
