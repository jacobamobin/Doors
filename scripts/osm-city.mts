// Usage: node scripts/osm-city.mts --overture <toronto-buildings.jsonl>   (bulk extract, used)
//        node scripts/osm-city.mts [--fetch-only] [--refetch]              (per-chunk Overpass)
// Every building in the City of Toronto (Etobicoke to Scarborough, the lake to Steeles) for the city
// view's 3D. The downtown core is left out: public/geo/buildings.json (scripts/osm-buildings.mts)
// carries it in full detail.
// Source used: Overture Maps buildings, release 2026-11-18.0 (OpenStreetMap © OpenStreetMap
// contributors, ODbL, plus the open ML footprints Overture merges in), extracted in bulk with DuckDB:
//   COPY (SELECT id, height, num_floors, class, subtype, ST_AsText(geometry) AS wkt
//     FROM read_parquet('s3://overturemaps-us-west-2/release/2026-11-18.0/theme=buildings/type=building/*', hive_partitioning=1)
//     WHERE bbox.xmin > -79.64 AND bbox.xmax < -79.115 AND bbox.ymin > 43.58 AND bbox.ymax < 43.856
//   ) TO 'toronto-buildings.jsonl' (FORMAT JSON);
// (per-chunk Overpass was tried first and timed out on every chunk at city scale.)
// Height: the height tag, else building:levels x 3.2 m + 1, else a plausible default by type and
// footprint area (a house reads as a house, a plaza as a plaza).
// Output: apps/web/public/geo/city/index.json and one binary tile per grid cell, {i}_{j}.bin:
//   per building: uint16 height (dm), uint8 point count n, then n x (uint16 dx, uint16 dy) in 1e-6
//   degrees from the cell's south-west corner (little endian).
// Raw Overpass extracts are cached in apps/web/.cache/osm/city (gitignored). Fetches run one at a
// time per Overpass host, on two hosts at once.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'apps/web/.cache/osm/city');
const OUT = join(ROOT, 'apps/web/public/geo/city');
const REFETCH = process.argv.includes('--refetch');
const FETCH_ONLY = process.argv.includes('--fetch-only');
/** the City of Toronto's bounding box */
const CITY = { s: 43.58, w: -79.64, n: 43.856, e: -79.115 };
/** downtown, served by buildings.json (must match scripts/osm-buildings.mts) */
const CORE = { s: 43.6, w: -79.442, n: 43.712, e: -79.336 };
/** fetch chunks */
const FY = 6, FX = 8;
/** tile grid */
const TY = 0.02, TX = 0.025;
const UA = 'rooms-geo-build/1.0 (static map build; one request at a time per host)';
const HOSTS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];

interface El { type: 'way'; id: number; tags?: Record<string, string>; geometry?: ({ lat: number; lon: number } | null)[] }
type P = [number, number];

async function fetchChunk(i: number, j: number, host: string): Promise<boolean> {
  const file = join(CACHE, `${i}_${j}.json`);
  if (!REFETCH && existsSync(file)) return true;
  const dLat = (CITY.n - CITY.s) / FY, dLng = (CITY.e - CITY.w) / FX;
  const b = `${(CITY.s + j * dLat).toFixed(5)},${(CITY.w + i * dLng).toFixed(5)},${(CITY.s + (j + 1) * dLat).toFixed(5)},${(CITY.w + (i + 1) * dLng).toFixed(5)}`;
  const q = `[out:json][timeout:600][maxsize:1073741824];way["building"](${b});out tags geom;`;
  const t0 = Date.now();
  const res = await fetch(host, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA }, body: new URLSearchParams({ data: q }) }).catch((e) => ({ status: -1, text: async () => String(e) }) as const);
  const text = await res.text();
  if (res.status === 200 && text.startsWith('{')) {
    const body = JSON.parse(text) as { elements: El[]; remark?: string };
    if (!body.remark || !/error|timed out|out of memory/i.test(body.remark)) {
      writeFileSync(file, text);
      console.log(`${i}_${j}: ${body.elements.length} ways from ${new URL(host).host} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      return true;
    }
  }
  console.warn(`${i}_${j}: ${res.status} from ${new URL(host).host}: ${text.slice(0, 100).replace(/\s+/g, ' ')}`);
  return false;
}

async function fetchAll() {
  mkdirSync(CACHE, { recursive: true });
  const todo: [number, number][] = [];
  for (let i = 0; i < FX; i++) for (let j = 0; j < FY; j++) todo.push([i, j]);
  const fails = new Map<string, number>();
  await Promise.all(HOSTS.map(async (host) => {
    while (todo.length) {
      const [i, j] = todo.shift()!;
      const ok = await fetchChunk(i, j, host);
      if (!ok) {
        const k = `${i}_${j}`, n = (fails.get(k) ?? 0) + 1;
        fails.set(k, n);
        if (n > 8) throw new Error(`chunk ${k} failed`);
        todo.push([i, j]);
        await new Promise((r) => setTimeout(r, Math.min(60000, 4000 * 2 ** n)));
      } else await new Promise((r) => setTimeout(r, 1500));
    }
  }));
}

const KX = 111320 * Math.cos((43.7 * Math.PI) / 180), KY = 110540;
const area = (r: P[]) => Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * KX * q[1] * KY - q[0] * KX * p[1] * KY; }, 0) / 2);
function simplify(l: P[], tol: number): P[] {
  if (l.length < 4) return l;
  const keep = new Uint8Array(l.length); keep[0] = keep[l.length - 1] = 1;
  const st: [number, number][] = [[0, l.length - 1]];
  while (st.length) {
    const [a, b] = st.pop()!;
    const ax = l[a][0] * KX, ay = l[a][1] * KY, bx = l[b][0] * KX, by = l[b][1] * KY, dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const px = l[i][0] * KX, py = l[i][1] * KY;
      const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      if (d > best) { best = d; bi = i; }
    }
    if (best > tol) { keep[bi] = 1; st.push([a, bi], [bi, b]); }
  }
  return l.filter((_, i) => keep[i]);
}
const num = (v?: string) => { const m = v?.match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : NaN; };
function heightOf(t: Record<string, string>, a: number): number {
  const h = num(t.height);
  if (Number.isFinite(h) && h > 1 && h < 600) return h;
  const lv = num(t['building:levels']);
  if (Number.isFinite(lv) && lv > 0 && lv < 120) return lv * 3.2 + 1;
  const b = t.building;
  if (b === 'garage' || b === 'garages' || b === 'shed' || b === 'carport' || b === 'roof' || b === 'hut') return 3.5;
  if (b === 'house' || b === 'detached' || b === 'semidetached_house' || b === 'terrace' || b === 'residential' && a < 300) return 7.5;
  if (b === 'apartments') return a > 1500 ? 30 : a > 600 ? 16 : 11;
  if (b === 'industrial' || b === 'warehouse' || b === 'retail' || b === 'supermarket') return a > 5000 ? 11 : 8;
  if (b === 'school' || b === 'church' || b === 'commercial' || b === 'office') return a > 3000 ? 14 : 10;
  return a < 160 ? 7 : a < 500 ? 8.5 : a < 2000 ? 10 : 12;
}

/** outer rings of a WKT POLYGON / MULTIPOLYGON */
function wktRings(w: string): P[][] {
  const out: P[][] = [];
  w = w.replace(/\s*\(\s*/g, '(').replace(/\s*\)/g, ')').replace(/\)\s*,\s*\(/g, '),(');
  // each polygon's first ring follows "((" ; holes follow "),("
  const polys = w.startsWith('MULTIPOLYGON') ? w.slice(w.indexOf('(((') + 1).split(')),((') : [w.slice(w.indexOf('((') + 1)];
  for (const p of polys) {
    const outer = p.replace(/^\(+/, '').split('),(')[0].replace(/\)+$/, '');
    out.push(outer.split(',').map((xy) => { const [x, y] = xy.trim().split(' ').map(Number); return [x, y] as P; }));
  }
  return out;
}
async function* overture(file: string): AsyncGenerator<{ id: number; tags: Record<string, string>; ring: P[] }> {
  let n = 0;
  for await (const line of createInterface({ input: createReadStream(file) })) {
    if (!line.trim()) continue;
    const r = JSON.parse(line) as { height: number | null; num_floors: number | null; class: string | null; subtype: string | null; wkt: string };
    const tags: Record<string, string> = {};
    if (r.height != null) tags.height = String(r.height);
    if (r.num_floors != null) tags['building:levels'] = String(r.num_floors);
    tags.building = r.class ?? (r.subtype === 'residential' ? 'residential' : r.subtype ?? 'yes');
    for (const ring of wktRings(r.wkt)) yield { id: n++, tags, ring };
  }
}
async function* overpass(): AsyncGenerator<{ id: number; tags: Record<string, string>; ring: P[] }> {
  for (let i = 0; i < FX; i++) for (let j = 0; j < FY; j++) {
    const els = (JSON.parse(readFileSync(join(CACHE, `${i}_${j}.json`), 'utf8')) as { elements: El[] }).elements;
    for (const e of els) if (e.type === 'way') yield { id: e.id, tags: e.tags ?? {}, ring: (e.geometry ?? []).filter((c): c is { lat: number; lon: number } => !!c).map((c) => [c.lon, c.lat]) };
  }
}

async function build(src: AsyncGenerator<{ id: number; tags: Record<string, string>; ring: P[] }>) {
  const NY = Math.ceil((CITY.n - CITY.s) / TY), NX = Math.ceil((CITY.e - CITY.w) / TX);
  const tiles = new Map<string, number[][]>();
  const seen = new Set<number>();
  let total = 0, small = 0, core = 0;
  {
    for await (const e of src) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      let r: P[] = e.ring;
      if (r.length > 3 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r = r.slice(0, -1);
      if (r.length < 3) continue;
      const a = area(r);
      if (a < 25) { small++; continue; }
      let cx = 0, cy = 0;
      for (const p of r) { cx += p[0]; cy += p[1]; }
      cx /= r.length; cy /= r.length;
      if (cy < CITY.s || cy >= CITY.n || cx < CITY.w || cx >= CITY.e) continue;
      if (cy > CORE.s && cy < CORE.n && cx > CORE.w && cx < CORE.e) { core++; continue; }
      r = simplify([...r, r[0]], 0.9).slice(0, -1);
      if (r.length < 3 || r.length > 255) continue;
      const ty = Math.floor((cy - CITY.s) / TY), tx = Math.floor((cx - CITY.w) / TX);
      const oy = CITY.s + ty * TY, ox = CITY.w + tx * TX;
      const h = heightOf(e.tags, a);
      const row = [Math.round(h * 10), r.length];
      let ok = true;
      for (const p of r) {
        const dx = Math.round((p[0] - ox) * 1e6), dy = Math.round((p[1] - oy) * 1e6);
        // a footprint straddling the cell edge may reach a little past it
        if (dx < 0 || dy < 0 || dx > 65535 || dy > 65535) { ok = false; break; }
        row.push(dx, dy);
      }
      if (!ok) continue;
      const k = `${tx}_${ty}`;
      if (!tiles.has(k)) tiles.set(k, []);
      tiles.get(k)!.push(row);
      total++;
    }
  }
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const index: Record<string, number> = {};
  let raw = 0, gz = 0;
  for (const [k, rows] of tiles) {
    let n = 0;
    for (const r of rows) n += 3 + (r.length - 2) * 2;
    const buf = Buffer.alloc(n);
    let o = 0;
    for (const r of rows) {
      buf.writeUInt16LE(Math.min(65535, r[0]), o); o += 2;
      buf.writeUInt8(r[1], o); o += 1;
      for (let q = 2; q < r.length; q++) { buf.writeUInt16LE(r[q], o); o += 2; }
    }
    writeFileSync(join(OUT, `${k}.bin`), buf);
    index[k] = rows.length;
    raw += buf.length; gz += gzipSync(buf).length;
  }
  writeFileSync(join(OUT, 'index.json'), JSON.stringify({ box: CITY, core: CORE, cell: [TX, TY], grid: [NX, NY], tiles: index }));
  console.log(`${total} buildings in ${tiles.size} tiles (${core} left to the downtown set, ${small} too small): ${(raw / 1e6).toFixed(1)} MB raw, ${(gz / 1e6).toFixed(1)} MB gzip`);
}

const ov = process.argv.indexOf('--overture');
if (ov > 0) await build(overture(process.argv[ov + 1]));
else { await fetchAll(); if (!FETCH_ONLY) await build(overpass()); }
