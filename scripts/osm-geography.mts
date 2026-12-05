// Usage: node scripts/osm-geography.mts [--refetch]
// Builds apps/web/public/geo/gta.json, the static map under the city view, from OpenStreetMap
// (© OpenStreetMap contributors, ODbL): the Lake Ontario shore with the Toronto Islands, the
// freeways, the main rivers, big parks, municipal boundaries, TTC subway and GO rail lines and the
// downtown street grid. Raw Overpass extracts are cached in apps/web/.cache/osm (gitignored); pass
// --refetch to download them again. Everything is clipped to the GTA box and simplified hard.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = join(ROOT, 'apps/web/.cache/osm');
const OUT = join(ROOT, 'apps/web/public/geo/gta.json');
const REFETCH = process.argv.includes('--refetch');

/** south, west, north, east: a little wider than the city view's GTA box */
const BOX = { s: 43.2, w: -80.1, n: 44.35, e: -78.65 };
const B = `${BOX.s},${BOX.w},${BOX.n},${BOX.e}`;
/** downtown, for the street grid */
const DT = { s: 43.632, w: -79.435, n: 43.678, e: -79.345 };
const D = `${DT.s},${DT.w},${DT.n},${DT.e}`;

const QUERIES: Record<string, string> = {
  lakeOuter: `rel(1206310);way(r:"outer")(${B});out geom;`,
  lakeInner: `rel(1206310);way(r:"inner")(${B});out geom;`,
  highways: `(way["highway"="motorway"](${B});way["highway"="trunk"]["name"~"Allen Road|William R. Allen"](${B}););out geom;`,
  rivers: `way["waterway"="river"]["name"~"^(Don River|West Don River|East Don River|Humber River|East Humber River|West Humber River|Rouge River|Little Rouge Creek|Little Rouge River|Credit River)$"](${B});out geom;`,
  parks: `(${['High Park', 'Toronto Island Park', 'Tommy Thompson Park', 'Downsview Park', 'Sunnybrook Park', 'Centennial Park', 'Earl Bales Park', 'Rouge National Urban Park'].map((n) => `wr["name"="${n}"](${B});`).join('')});out geom;`,
  boundaries: `rel["boundary"="administrative"]["admin_level"~"^(6|8)$"](${B});way(r)(${B});out geom;`,
  subway: `rel["route"~"^(subway|light_rail)$"]["network"="TTC"](${B});out body;way(r)["railway"];out geom;`,
  rail: `rel["route"="train"]["network"~"GO"](${B});way(r)["railway"="rail"](${B});out geom;`,
  streets: `way["highway"~"^(trunk|primary|secondary|tertiary)$"]["name"~"^(Yonge Street|Bloor Street (East|West)|Queen Street (East|West)|King Street (East|West)|Dundas Street (East|West)|University Avenue|Spadina Avenue|Bathurst Street|Front Street (East|West)|Queens Quay (East|West)?|College Street|Bay Street)$"](${D});out geom;`,
};

interface El { type: 'way' | 'relation' | 'node'; id: number; tags?: Record<string, string>; geometry?: { lat: number; lon: number }[]; members?: { type: string; ref: number; role: string; geometry?: { lat: number; lon: number }[] }[] }

async function get(name: string): Promise<El[]> {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, `${name}.json`);
  if (!REFETCH && existsSync(file)) return (JSON.parse(readFileSync(file, 'utf8')) as { elements: El[] }).elements;
  for (let attempt = 0; attempt < 4; attempt++) {
    const host = attempt % 2 ? 'https://overpass.private.coffee/api/interpreter' : 'https://overpass-api.de/api/interpreter';
    const res = await fetch(host, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'rooms-geo-build/1.0' },
      body: new URLSearchParams({ data: `[out:json][timeout:180];${QUERIES[name]}` }),
    });
    const text = res.ok ? await res.text() : '';
    if (text.startsWith('{')) {
      const body = JSON.parse(text) as { elements: El[]; remark?: string };
      if (!body.remark?.includes('error')) { writeFileSync(file, text); return body.elements; }
    }
    console.warn(`${name}: ${res.status} from ${host}, retrying`);
    await new Promise((r) => setTimeout(r, 15000 * (attempt + 1)));
  }
  throw new Error(`overpass ${name} failed`);
}

type P = [number, number]; // lng, lat
type Line = P[];
const KX = 111320 * Math.cos((43.7 * Math.PI) / 180), KY = 110540; // metres per degree here
const geom = (g: { lat: number; lon: number }[] | undefined): Line => (g ?? []).filter(Boolean).map((c) => [c.lon, c.lat]);

/** Douglas-Peucker in metres */
function simplify(l: Line, tol: number): Line {
  if (l.length < 3) return l;
  const keep = new Uint8Array(l.length); keep[0] = keep[l.length - 1] = 1;
  const stack: [number, number][] = [[0, l.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = l[a][0] * KX, ay = l[a][1] * KY, bx = l[b][0] * KX, by = l[b][1] * KY;
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const px = l[i][0] * KX, py = l[i][1] * KY;
      let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      if (d > best) { best = d; bi = i; }
    }
    if (best > tol) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return l.filter((_p, i) => keep[i]);
}

const inBox = (p: P, b = BOX) => p[0] >= b.w && p[0] <= b.e && p[1] >= b.s && p[1] <= b.n;
/** Liang-Barsky: the pieces of a line inside the box */
function clip(l: Line, b = BOX): Line[] {
  const out: Line[] = [];
  let cur: Line = [];
  for (let i = 1; i < l.length; i++) {
    const [x0, y0] = l[i - 1], [x1, y1] = l[i];
    const dx = x1 - x0, dy = y1 - y0;
    let t0 = 0, t1 = 1, ok = true;
    for (const [p, q] of [[-dx, x0 - b.w], [dx, b.e - x0], [-dy, y0 - b.s], [dy, b.n - y0]] as [number, number][]) {
      if (p === 0) { if (q < 0) { ok = false; break; } continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) { ok = false; break; } if (r > t0) t0 = r; } else { if (r < t0) { ok = false; break; } if (r < t1) t1 = r; }
    }
    if (!ok) { if (cur.length > 1) out.push(cur); cur = []; continue; }
    const a: P = [x0 + t0 * dx, y0 + t0 * dy], c: P = [x0 + t1 * dx, y0 + t1 * dy];
    if (!cur.length) cur.push(a);
    cur.push(c);
    if (t1 < 1) { if (cur.length > 1) out.push(cur); cur = []; }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

const key = (p: P) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`;
/** Join lines that share end points into longer chains (fewer repeated points). */
function stitch(lines: Line[]): Line[] {
  const pool = lines.filter((l) => l.length > 1).map((l) => [...l]);
  const out: Line[] = [];
  const ends = new Map<string, Set<number>>();
  const add = (k: string, i: number) => (ends.get(k) ?? ends.set(k, new Set()).get(k)!).add(i);
  pool.forEach((l, i) => { add(key(l[0]), i); add(key(l[l.length - 1]), i); });
  const used = new Uint8Array(pool.length);
  const take = (k: string, self: number) => { for (const j of ends.get(k) ?? []) if (!used[j] && j !== self) return j; return -1; };
  for (let i = 0; i < pool.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    let chain = pool[i];
    for (let dir = 0; dir < 2; dir++) {
      for (;;) {
        const j = take(key(chain[chain.length - 1]), i);
        if (j < 0) break;
        used[j] = 1;
        const o = pool[j];
        chain = key(o[0]) === key(chain[chain.length - 1]) ? chain.concat(o.slice(1)) : chain.concat([...o].reverse().slice(1));
      }
      chain.reverse();
    }
    out.push(chain);
  }
  return out;
}

const lenM = (l: Line) => l.reduce((s, p, i) => (i ? s + Math.hypot((p[0] - l[i - 1][0]) * KX, (p[1] - l[i - 1][1]) * KY) : 0), 0);
const areaM = (r: Line) => Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + (p[0] * KX) * (q[1] * KY) - (q[0] * KX) * (p[1] * KY); }, 0) / 2);
const round = (l: Line, d = 4): Line => {
  const f = 10 ** d, out: Line = [];
  for (const p of l) { const q: P = [Math.round(p[0] * f) / f, Math.round(p[1] * f) / f]; const z = out[out.length - 1]; if (!z || z[0] !== q[0] || z[1] !== q[1]) out.push(q); }
  return out;
};
function inside(p: P, ring: Line) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
/** lines: clip, stitch, simplify, drop short bits, round */
const lines = (ls: Line[], tol: number, min: number, d = 4, box = BOX) =>
  stitch(ls.flatMap((l) => clip(l, box))).map((l) => round(simplify(l, tol), d)).filter((l) => l.length > 1 && lenM(l) >= min);
/** closed rings from ways (stitched), simplified */
const rings = (ls: Line[], tol: number, minArea: number) =>
  stitch(ls).filter((r) => r.length > 3 && key(r[0]) === key(r[r.length - 1])).map((r) => round(simplify(r, tol))).filter((r) => r.length > 3 && areaM(r) >= minArea);

const features: object[] = [];
const F = (kind: string, geometry: object, props: Record<string, unknown> = {}) => features.push({ type: 'Feature', properties: { kind, ...props }, geometry });

// ---- Lake Ontario: the shore inside the box, closed far to the south; islands as holes ----
const outer = (await get('lakeOuter')).map((w) => geom(w.geometry));
const shore = stitch(outer.flatMap((l) => clip(l))).sort((a, b) => lenM(b) - lenM(a));
const main = round(simplify(shore[0], 35));
// close the shore far out in the lake: each end runs straight out past the box edge it meets, then
// round the south side, so the water reaches every edge of the map the lake touches
const far = BOX.s - 0.6, east = BOX.e + 1, west = BOX.w - 1;
const out = (p: P): P => {
  const d = [[Math.abs(p[0] - BOX.e), [east, p[1]]], [Math.abs(p[0] - BOX.w), [west, p[1]]], [Math.abs(p[1] - BOX.s), [p[0], far]]] as [number, P][];
  return d.sort((a, b) => a[0] - b[0])[0][1];
};
const a0 = main[0], a1 = main[main.length - 1];
const o1 = out(a1), o0 = out(a0);
// round the south: from the end's exit to the far south corners, then to the start's exit
const corner = (p: P): P[] => (p[1] === far ? [] : [[p[0], far]]);
const lake: Line = [...main, o1, ...corner(o1), ...corner(o0), o0, main[0]];
const islands = rings((await get('lakeInner')).map((w) => geom(w.geometry)), 15, 20000).filter((r) => r.every((p) => inBox(p)));
F('water', { type: 'Polygon', coordinates: [lake, ...islands] }, { name: 'Lake Ontario' });
// the rest of the shore inside the box (Hamilton Harbour side bits), as lines
const shoreBits = shore.slice(1).map((l) => round(simplify(l, 35))).filter((l) => lenM(l) > 800);
if (shoreBits.length) F('shore', { type: 'MultiLineString', coordinates: shoreBits });
const inLake = (p: P) => inside(p, lake) && !islands.some((r) => inside(p, r));

// ---- freeways ----
const hw = await get('highways');
/** one name per freeway, as people say it */
function refOf(t: Record<string, string> = {}): string {
  const name = t.name ?? '';
  if (/Allen/.test(name)) return 'Allen Rd';
  if (/Don Valley/.test(name)) return 'DVP';
  if (/Gardiner/.test(name)) return 'Gardiner';
  if (/Queen Elizabeth Way/.test(name)) return 'QEW';
  const r = (t.ref ?? '').split(';')[0].trim().replace(/\s*ETR$/, '');
  if (r) return r;
  const m = /Highway (\d+)/.exec(name);
  return m ? m[1] : name;
}
const MAJOR = new Set(['401', '404', 'DVP', '427', 'QEW', 'Gardiner', '400', '407', '410', '403', '412', '418', 'Allen Rd', '409']);
const byRef = new Map<string, Line[]>();
for (const w of hw) {
  const ref = refOf(w.tags);
  (byRef.get(ref) ?? byRef.set(ref, []).get(ref)!).push(geom(w.geometry));
}
for (const [ref, ls] of byRef) {
  // the two carriageways of a divided freeway sit ~30 m apart: a 60 m tolerance keeps the shape, one line per side
  const out = lines(ls, 60, 600);
  if (!out.length) continue;
  const major = MAJOR.has(ref);
  F('highway', { type: 'MultiLineString', coordinates: out }, { ref, major });
  if (!major) continue;
  // shields along the freeway: one per ~18 km of its longest piece inside the box
  const longest = [...out].sort((a, b) => lenM(b) - lenM(a))[0];
  const total = lenM(longest), n = Math.max(1, Math.min(4, Math.round(total / 18000)));
  for (let k = 0; k < n; k++) {
    let want = (total * (k + 0.5)) / n, at: P = longest[0];
    for (let i = 1; i < longest.length; i++) {
      const a = longest[i - 1], b = longest[i];
      const d = Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY);
      if (d >= want) { const t = want / d; at = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]; break; }
      want -= d;
    }
    if (inBox(at, { s: 43.25, w: -80.05, n: 44.3, e: -78.7 })) F('shield', { type: 'Point', coordinates: round([at])[0] }, { ref });
  }
}

// ---- rivers ----
const rv = await get('rivers');
F('river', { type: 'MultiLineString', coordinates: lines(rv.map((w) => geom(w.geometry)), 40, 500) });

// ---- parks ----
for (const el of await get('parks')) {
  const name = el.tags?.name ?? '';
  const ways = el.type === 'way' ? [geom(el.geometry)] : (el.members ?? []).filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => geom(m.geometry));
  const rs = rings(ways, 25, 150000);
  if (rs.length) F('park', { type: 'MultiPolygon', coordinates: rs.map((r) => [r]) }, { name });
}

// ---- municipal boundaries (on land) ----
const bd = await get('boundaries');
const seenWay = new Set<number>();
const bl: Line[] = [];
for (const w of bd) {
  if (w.type !== 'way' || seenWay.has(w.id)) continue;
  seenWay.add(w.id);
  if (w.tags?.maritime === 'yes') continue;
  bl.push(geom(w.geometry));
}
// cut the boundary lines where they run out over the lake
const landOnly: Line[] = [];
for (const l of bl) {
  let cur: Line = [];
  for (const p of l) { if (inLake(p)) { if (cur.length > 1) landOnly.push(cur); cur = []; } else cur.push(p); }
  if (cur.length > 1) landOnly.push(cur);
}
F('boundary', { type: 'MultiLineString', coordinates: lines(landOnly, 90, 400) });

// ---- TTC subway and light rail, coloured by line ----
const sub = await get('subway');
const wayGeom = new Map<number, Line>();
for (const e of sub) if (e.type === 'way') wayGeom.set(e.id, geom(e.geometry));
const lineWays = new Map<string, { colour: string; ways: Set<number> }>();
for (const r of sub) {
  if (r.type !== 'relation') continue;
  const ref = r.tags?.ref ?? r.tags?.name ?? '';
  const k = ref.replace(/\D+/g, '') || ref;
  const x = lineWays.get(k) ?? lineWays.set(k, { colour: r.tags?.colour ?? '#888888', ways: new Set() }).get(k)!;
  for (const m of r.members ?? []) if (m.type === 'way' && wayGeom.has(m.ref)) x.ways.add(m.ref);
}
for (const [k, { colour, ways }] of lineWays) {
  const out = lines([...ways].map((id) => wayGeom.get(id)!), 20, 200, 5);
  if (out.length) F('subway', { type: 'MultiLineString', coordinates: out }, { line: k, colour });
}

// ---- GO rail ----
const rail = await get('rail');
F('rail', { type: 'MultiLineString', coordinates: lines(rail.filter((w) => w.type === 'way').map((w) => geom(w.geometry)), 40, 600) });

// ---- downtown streets, with a label each ----
const st = await get('streets');
const byName = new Map<string, Line[]>();
for (const w of st) {
  const name = (w.tags?.name ?? '').replace(/ (East|West)$/, '');
  (byName.get(name) ?? byName.set(name, []).get(name)!).push(geom(w.geometry));
}
for (const [name, ls] of byName) {
  const out = lines(ls, 12, 150, 5, DT);
  if (!out.length) continue;
  F('street', { type: 'MultiLineString', coordinates: out }, { name });
  // the label sits on the middle of the longest piece, along its direction
  const longest = [...out].sort((a, b) => lenM(b) - lenM(a))[0];
  let half = lenM(longest) / 2, at: P = longest[0], angle = 0;
  for (let i = 1; i < longest.length; i++) {
    const a = longest[i - 1], b = longest[i];
    const d = Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY);
    if (d >= half) { const t = half / d; at = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]; angle = Math.atan2((b[1] - a[1]) * KY, (b[0] - a[0]) * KX); break; }
    half -= d;
  }
  F('street-label', { type: 'Point', coordinates: round([at], 5)[0] }, { name, angle: Math.round(((angle * 180) / Math.PI) * 10) / 10 });
}

// ---- labels: towns (rank 1 always, 2 from the whole GTA, 3 closer) and the lake ----
const PLACES: [string, number, number, number][] = [
  ['Toronto', 1, -79.383, 43.66], ['Mississauga', 1, -79.64, 43.59], ['Brampton', 1, -79.76, 43.7],
  ['Vaughan', 2, -79.53, 43.84], ['Markham', 2, -79.32, 43.88], ['Richmond Hill', 2, -79.44, 43.9], ['Scarborough', 2, -79.24, 43.775],
  ['Oakville', 2, -79.69, 43.45], ['Pickering', 2, -79.09, 43.84], ['Ajax', 2, -79.02, 43.86], ['Oshawa', 2, -78.86, 43.91], ['Newmarket', 2, -79.46, 44.05],
  ['North York', 3, -79.42, 43.77], ['Etobicoke', 3, -79.53, 43.65], ['Burlington', 3, -79.8, 43.33], ['Milton', 3, -79.88, 43.52],
  ['Whitby', 3, -78.94, 43.9], ['Aurora', 3, -79.45, 44.0], ['Stouffville', 3, -79.25, 43.97],
];
// keep the hand-placed anchors from the previous file when it has them (they were nudged apart)
try {
  const prev = JSON.parse(readFileSync(OUT, 'utf8')) as { features: { properties: { kind: string; name?: string }; geometry: { coordinates: number[] } }[] };
  for (const f of prev.features) {
    const p = PLACES.find((x) => x[0] === f.properties.name);
    if (p && f.properties.kind === 'place') { p[2] = f.geometry.coordinates[0]; p[3] = f.geometry.coordinates[1]; }
  }
} catch { /* first run */ }
for (const [name, rank, lng, lat] of PLACES) F('place', { type: 'Point', coordinates: [lng, lat] }, { name, rank });
F('water-label', { type: 'Point', coordinates: [-79.38, 43.5] }, { name: 'Lake Ontario', rank: 1 });

const fc = { type: 'FeatureCollection', properties: { source: 'Data © OpenStreetMap contributors, ODbL (openstreetmap.org/copyright). Built by scripts/osm-geography.mts; clipped to the GTA and simplified for display.' }, features };
const json = JSON.stringify(fc);
writeFileSync(OUT, json);
const kinds = new Map<string, number>();
for (const f of features as { properties: { kind: string } }[]) kinds.set(f.properties.kind, (kinds.get(f.properties.kind) ?? 0) + JSON.stringify(f).length);
console.log(`wrote ${OUT}: ${(json.length / 1024).toFixed(0)} KB`, Object.fromEntries([...kinds].map(([k, v]) => [k, `${(v / 1024).toFixed(0)} KB`])));
