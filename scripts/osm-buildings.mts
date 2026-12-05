// Usage: node scripts/osm-buildings.mts [--refetch]
// The downtown core's buildings for the city view's 3D skyline, from OpenStreetMap (© OpenStreetMap
// contributors, ODbL): every building footprint from Eglinton Ave to the lake, Dufferin St to the DVP,
// with its height (height, else building:levels x 3.2 m, else a fallback by building type). Where a
// building is mapped in parts (building:part, as most downtown towers are), the parts are used and the
// outline is dropped, so towers keep their setbacks and podiums.
// Output: apps/web/public/geo/buildings.json, { box, enc, b: [[h, min, x0, y0, dx1, dy1, ...], ...] }
// with heights in decimetres and footprints in 1e-6 degrees (first point absolute, then deltas).
// Raw Overpass extracts are cached in apps/web/.cache/osm/buildings (gitignored).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'apps/web/.cache/osm/buildings');
const OUT = join(ROOT, 'apps/web/public/geo/buildings.json');
const REFETCH = process.argv.includes('--refetch');
const CORE = { s: 43.6, w: -79.442, n: 43.712, e: -79.336 };
const SPLIT = 4;
const UA = 'rooms-geo-build/1.0 (static map build; one request at a time)';

interface El { type: 'way' | 'relation'; id: number; tags?: Record<string, string>; geometry?: ({ lat: number; lon: number } | null)[]; members?: { type: string; role: string; geometry?: ({ lat: number; lon: number } | null)[] }[] }
type P = [number, number];

let last = 0;
const HOSTS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
async function chunk(i: number, j: number): Promise<El[]> {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, `${i}_${j}.json`);
  if (!REFETCH && existsSync(file)) return (JSON.parse(readFileSync(file, 'utf8')) as { elements: El[] }).elements;
  const dLat = (CORE.n - CORE.s) / SPLIT, dLng = (CORE.e - CORE.w) / SPLIT;
  const b = `${CORE.s + j * dLat},${CORE.w + i * dLng},${CORE.s + (j + 1) * dLat},${CORE.w + (i + 1) * dLng}`;
  const q = `[out:json][timeout:180];(way["building"](${b});way["building:part"](${b});rel["building"]["type"="multipolygon"](${b}););out tags geom;`;
  for (let attempt = 0; attempt < 9; attempt++) {
    const wait = last + 1500 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const host = HOSTS[attempt % HOSTS.length];
    let status = 0, text = '';
    try {
      const res = await fetch(host, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA }, body: new URLSearchParams({ data: q }) });
      status = res.status; text = await res.text();
    } catch (e) { status = -1; text = (e as Error).message; }
    last = Date.now();
    if (status === 200 && text.startsWith('{')) {
      const body = JSON.parse(text) as { elements: El[]; remark?: string };
      if (!body.remark || !/error|timed out|out of memory/i.test(body.remark)) { writeFileSync(file, text); return body.elements; }
      text = body.remark;
    }
    const back = Math.min(60000, 5000 * 2 ** attempt);
    console.warn(`${i}_${j}: ${status} ${text.slice(0, 100).replace(/\s+/g, ' ')}; retrying in ${back / 1000}s`);
    await new Promise((r) => setTimeout(r, back));
  }
  throw new Error(`buildings ${i}_${j} failed`);
}

const KX = 111320 * Math.cos((43.66 * Math.PI) / 180), KY = 110540;
const ring = (g: El['geometry']): P[] => (g ?? []).filter((c): c is { lat: number; lon: number } => !!c).map((c) => [c.lon, c.lat]);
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
function inside(p: P, r: P[]) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > p[1]) !== (r[j][1] > p[1]) && p[0] < ((r[j][0] - r[i][0]) * (p[1] - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
  return c;
}
const num = (v?: string) => { const n = parseFloat((v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
/** metres: height, else levels x 3.2 (+ roof levels), else by type */
const FALLBACK: Record<string, number> = { house: 7, detached: 7, semidetached_house: 7, terrace: 8, garage: 3, garages: 3, shed: 3, roof: 5, apartments: 14, residential: 9, commercial: 12, retail: 7, office: 18, industrial: 9, warehouse: 9, school: 10, university: 16, college: 14, hospital: 22, church: 14, hotel: 30, train_station: 16, stadium: 30, parking: 10, construction: 6 };
function heightOf(t: Record<string, string>): [number, number] {
  let h = num(t.height);
  const lv = num(t['building:levels']), roofLv = num(t['roof:levels']);
  if (!Number.isFinite(h) && Number.isFinite(lv)) h = (lv + (Number.isFinite(roofLv) ? roofLv * 0.5 : 0)) * 3.2 + 1;
  if (!Number.isFinite(h)) h = FALLBACK[t.building ?? t['building:part'] ?? ''] ?? 8;
  let min = num(t.min_height);
  const minLv = num(t['building:min_level']);
  if (!Number.isFinite(min)) min = Number.isFinite(minLv) ? minLv * 3.2 : 0;
  return [Math.max(2.5, Math.min(600, h)), Math.max(0, Math.min(h - 1, min))];
}

const seen = new Set<string>();
const outlines: { r: P[]; t: Record<string, string> }[] = [], parts: { r: P[]; t: Record<string, string> }[] = [];
for (let j = 0; j < SPLIT; j++) for (let i = 0; i < SPLIT; i++) {
  process.stdout.write(`${i}_${j} `);
  for (const el of await chunk(i, j)) {
    const k = `${el.type}${el.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const t = el.tags ?? {};
    const rs = el.type === 'way' ? [ring(el.geometry)] : (el.members ?? []).filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => ring(m.geometry));
    for (const r of rs) {
      if (r.length < 4) continue;
      if (t['building:part'] && t['building:part'] !== 'no') parts.push({ r, t });
      else if (t.building && t.building !== 'no') outlines.push({ r, t });
    }
  }
}
// outlines that have parts inside them give way to the parts
const partPts = parts.map((p) => { const n = p.r.length - 1; let x = 0, y = 0; for (let i = 0; i < n; i++) { x += p.r[i][0]; y += p.r[i][1]; } return [x / n, y / n] as P; });
const bb = (r: P[]) => r.reduce((a, p) => [Math.min(a[0], p[0]), Math.min(a[1], p[1]), Math.max(a[2], p[0]), Math.max(a[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
const keepOutlines = outlines.filter((o) => {
  const [w, s, e, n] = bb(o.r);
  return !partPts.some((p) => p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n && inside(p, o.r));
});
const out: number[][] = [];
let dropped = 0;
for (const { r, t } of [...keepOutlines, ...parts]) {
  // a closed ring, simplified to ~0.7 m, without its repeated closing point
  const s = simplify(r, 0.7);
  const open = s[0][0] === s[s.length - 1][0] && s[0][1] === s[s.length - 1][1] ? s.slice(0, -1) : s;
  const [h, min] = heightOf(t);
  if (open.length < 3 || area(open) < (h > 20 ? 15 : 35)) { dropped++; continue; }
  const c = open.reduce((a, p) => [a[0] + p[0] / open.length, a[1] + p[1] / open.length], [0, 0]);
  if (c[0] < CORE.w || c[0] > CORE.e || c[1] < CORE.s || c[1] > CORE.n) continue;
  const row = [Math.round(h * 10), Math.round(min * 10)];
  let px = 0, py = 0;
  for (const [x, y] of open) { const ix = Math.round(x * 1e6), iy = Math.round(y * 1e6); row.push(ix - px, iy - py); px = ix; py = iy; }
  out.push(row);
}
// tall first: the client can stop early on a tight triangle budget and still have the skyline
out.sort((a, b) => b[0] - a[0]);
const json = JSON.stringify({ source: 'Data © OpenStreetMap contributors, ODbL (openstreetmap.org/copyright). Built by scripts/osm-buildings.mts.', box: CORE, enc: '[height dm, min height dm, x0, y0, dx1, dy1, ...] in 1e-6 degrees (x is longitude); tallest first', b: out });
writeFileSync(OUT, json);
console.log(`\n${out.length} buildings (${parts.length} parts, ${outlines.length - keepOutlines.length} outlines replaced by parts, ${dropped} too small): ${(json.length / 1048576).toFixed(1)} MB raw, ${(gzipSync(json).length / 1048576).toFixed(2)} MB gzip`);
