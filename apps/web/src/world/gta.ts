/**
 * The Greater Toronto Area under the city view, from OpenStreetMap (© OpenStreetMap contributors).
 * Two static files in /public/geo, built by scripts/osm-geography.mts; no tiles are fetched:
 *  - gta.json, the overview: Lake Ontario with the Toronto Islands, the freeways with their shields,
 *    the main rivers, big parks, municipal boundaries, the TTC subway and light rail (one line per
 *    route, cased, with stations), every streetcar route, GO rail and the downtown grid.
 *  - core.json, fetched the first time the city view comes below ~30 km: every street from Eglinton
 *    to the lake, Dufferin to the DVP, with names, rail corridors, rivers, green space and a detailed
 *    waterfront. Inside its box it takes over from the overview's coarser lines as you come down.
 * Lines are ribbons with mitred joins, kept a constant width on screen; one draw call per kind.
 */
import * as THREE from 'three/webgpu';
import { attribute, color, float, length, positionLocal, positionWorld, smoothstep, uniform, vec3 } from 'three/tsl';
import { toLocal, type LatLng } from './projection';
import { waterColor } from './water';
import { fetchRetry } from './fetchretry';

type Rect = [number, number, number, number];
type Ring = number[][];
interface Feature {
  properties: { kind: string; name?: string; ref?: string; rank?: number; major?: boolean; colour?: string; line?: string; lines?: string; interchange?: boolean; angle?: number };
  geometry: { type: string; coordinates: unknown };
}
type Kind = 'place' | 'water' | 'shield' | 'street' | 'core-street' | 'station' | 'badge';
interface Label { name: string; rank: number; kind: Kind; p: THREE.Vector3; dir: THREE.Vector3 | null; el: HTMLDivElement; a: number; op: number; dot?: boolean; colour?: string }
interface Core {
  box: { s: number; w: number; n: number; e: number };
  water: number[][]; green: number[][]; rail: number[][]; rivers: number[][];
  streets: Record<string, number[][]>;
  labels: [string, number, number, number, number][];
}

const WATER = '#d6dfe4';
const SHORE = '#bcc7cd';
const PARK = '#e0e6d9';
const GREEN = '#e3e8dd';
const RIVER = '#c6d2d9';
const BOUNDARY = '#d6d2cc';
const ROAD = '#cdc7bf';
const ROAD_MINOR = '#dcd7d0';
const STREET = '#d3cec7';
const GO = '#cbc6bf';
const TRAM = '#d6d1ca';
const RAIL = '#c9c5bf';
const SUBWAY = '#c2bdb6';
const SUBWAY_CASE = '#e7e3dd';
const ST = { motorway: '#cbc5bd', primary: '#d2ccc4', secondary: '#d8d3cc', tertiary: '#ddd8d2', link: '#d8d3cc', minor: '#e3dfd9' } as Record<string, string>;
const ST_PX = { motorway: 2.6, primary: 2.3, secondary: 1.8, tertiary: 1.4, link: 1.2, minor: 0.9 } as Record<string, number>;

/** polylines as ribbons: one strip per line, mitred at each bend (no gaps, no spikes) */
class Ribbons {
  pos: number[] = []; off: number[] = []; col: number[] = []; w: number[] = []; idx: number[] = [];
  private c = new THREE.Color();
  line(pts: THREE.Vector3[], colour: string, px: number) {
    // drop repeated points
    const p = pts.filter((q, i) => !i || Math.hypot(q.x - pts[i - 1].x, q.z - pts[i - 1].z) > 1e-6);
    if (p.length < 2) return;
    this.c.set(colour);
    const base = this.pos.length / 3;
    for (let i = 0; i < p.length; i++) {
      const a = p[Math.max(0, i - 1)], b = p[i], c = p[Math.min(p.length - 1, i + 1)];
      // unit normals of the segments in and out; the mitre is their bisector, lengthened by 1/cos
      let n1x = 0, n1z = 0, n2x = 0, n2z = 0;
      if (i > 0) { const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz); n1x = -dz / L; n1z = dx / L; }
      if (i < p.length - 1) { const dx = c.x - b.x, dz = c.z - b.z, L = Math.hypot(dx, dz); n2x = -dz / L; n2z = dx / L; }
      if (i === 0) { n1x = n2x; n1z = n2z; }
      if (i === p.length - 1) { n2x = n1x; n2z = n1z; }
      let mx = n1x + n2x, mz = n1z + n2z;
      const ml = Math.hypot(mx, mz) || 1;
      mx /= ml; mz /= ml;
      const cos = mx * n2x + mz * n2z;
      const k = 1 / Math.max(0.5, cos); // a sharp bend is bevelled flat instead of a long spike
      for (const s of [1, -1]) { this.pos.push(b.x, 0, b.z); this.off.push(mx * k * s, mz * k * s); this.col.push(this.c.r, this.c.g, this.c.b); this.w.push(px); }
      if (i > 0) { const j = base + (i - 1) * 2; this.idx.push(j, j + 2, j + 1, j + 1, j + 2, j + 3); }
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('off', new THREE.Float32BufferAttribute(this.off, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('w', new THREE.Float32BufferAttribute(this.w, 1));
    g.setIndex(this.idx);
    return g;
  }
  get empty() { return !this.idx.length; }
}

/** a colour made darker, for a line's casing */
const darker = (hex: string, k = 0.62) => '#' + new THREE.Color(hex).multiplyScalar(k).getHexString();

/**
 * Every ground layer sits within ~2 m of the ground: their order comes from renderOrder and a depth
 * bias, not height, so a street or subway line passing a building's foot never shows as a band across
 * its walls (lines are a few pixels wide, so tens of metres wide from the city view).
 */
const lift = (y: number) => 0.4 + y * 0.12;

export class GtaMap {
  readonly group = new THREE.Group();
  private fade = uniform(0);
  /** the detailed (buildings) area's radius round the origin, where the freeways step back */
  private inner = uniform(1400);
  /** world units per screen pixel at the camera's distance: ribbons keep their width on screen */
  private upp = uniform(100);
  /** how much of each close-in layer shows (by camera distance) */
  private seeRail = uniform(0);
  private seeSubway = uniform(0);
  private seeTram = uniform(0);
  private seeStreets = uniform(0);
  /** the core's streets by class, and the core as a whole (it takes over inside its box) */
  private seeCore = uniform(0);
  private seeMinor = uniform(0);
  private seeTertiary = uniform(0);
  private seeSecondary = uniform(0);
  /** the core box in world units: min x, max x, min z, max z */
  private coreBox = { x0: uniform(0), x1: uniform(0), z0: uniform(0), z1: uniform(0) };
  private labels: Label[] = [];
  private loading: Promise<void> | null = null;
  private builtFor: LatLng | null = null;
  private coreState: 'none' | 'loading' | 'ready' | 'failed' = 'none';
  private coreGroup = new THREE.Group();
  private v = new THREE.Vector3();
  private v2 = new THREE.Vector3();

  constructor(scene: THREE.Scene, private host: HTMLElement, inner: number) {
    this.inner.value = inner;
    this.group.visible = false;
    this.group.add(this.coreGroup);
    scene.add(this.group);
  }

  private gtaData: Promise<{ features: Feature[] }> | null = null;
  /** Start fetching the map now (it is small, and must not queue behind the skyline on a slow line). */
  prefetch() {
    this.gtaData ??= fetchRetry('/geo/gta.json', 10).then((res) => {
      if (!res) throw new Error('gta unavailable');
      return res.json() as Promise<{ features: Feature[] }>;
    });
    // a failure is not kept: the next load() asks again
    this.gtaData.catch(() => { this.gtaData = null; });
    return this.gtaData;
  }

  /** something new is built (the map draws it on its next frame) */
  onChange: (() => void) | null = null;

  /** Build the map round `origin` (once per origin; the GeoJSON is fetched once). */
  load(origin: LatLng) {
    if (this.builtFor && this.builtFor.lat === origin.lat && this.builtFor.lng === origin.lng) return;
    this.builtFor = origin;
    this.coreState = 'none';
    this.loading = (async () => {
      const fc = await this.prefetch();
      if (this.builtFor !== origin) return;
      this.build(fc.features, origin);
      this.onChange?.();
    })().catch((e) => { console.warn('gta map unavailable', e); this.builtFor = null; });
  }

  /** The core streets, fetched once the city view first comes close. */
  private loadCore() {
    const origin = this.builtFor;
    if (!origin || this.coreState !== 'none') return;
    this.coreState = 'loading';
    void (async () => {
      const res = await fetchRetry('/geo/core.json', 10);
      if (!res) throw new Error('core unavailable');
      const core = (await res.json()) as Core;
      if (this.builtFor !== origin) { this.coreState = 'none'; return; }
      this.buildCore(core, origin);
      this.coreState = 'ready';
      this.onChange?.();
    })().catch((e) => { console.warn('core streets unavailable', e); this.coreState = 'failed'; });
  }

  /** 1 inside the core box (soft at its edge) once the core shows: the overview's coarse lines step back there */
  private coreMask() {
    const b = this.coreBox, p = positionWorld, e = float(120);
    const inX = smoothstep(b.x0, b.x0.add(e), p.x).mul(smoothstep(b.x1, b.x1.sub(e), p.x));
    const inZ = smoothstep(b.z0, b.z0.add(e), p.z).mul(smoothstep(b.z1, b.z1.sub(e), p.z));
    return float(1).sub(inX.mul(inZ).mul(this.seeCore));
  }

  private fill(parent: THREE.Object3D, shapes: THREE.Shape[], colour: string, opacity: THREE.Node, y: number, order: number, wet = false) {
    if (!shapes.length) return;
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    m.color = new THREE.Color(colour);
    m.colorNode = wet ? waterColor(colour) : color(colour);
    m.opacityNode = opacity;
    const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shapes, 4).rotateX(-Math.PI / 2), m);
    mesh.position.y = lift(y);
    mesh.renderOrder = order;
    parent.add(mesh);
  }

  private ribbon(parent: THREE.Object3D, r: Ribbons, opacity: THREE.Node, y: number, order: number) {
    if (r.empty) return;
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    const off = attribute('off', 'vec2');
    m.positionNode = positionLocal.add(vec3(off.x, 0, off.y).mul(attribute('w', 'float').mul(this.upp).mul(0.5)));
    m.colorNode = attribute('color', 'vec3');
    m.opacityNode = opacity;
    const mesh = new THREE.Mesh(r.geometry(), m);
    mesh.position.y = lift(y);
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    parent.add(mesh);
  }

  private label(kind: Kind, text: string, rank: number, p: THREE.Vector3, angle?: number, extra: Partial<Label> = {}) {
    const el = document.createElement('div');
    el.className =
      kind === 'shield' ? `gta-sh ${/^\d/.test(text) ? '' : 'named'}`
      : kind === 'street' || kind === 'core-street' ? `gta-st r${rank}`
      : kind === 'station' ? `gta-stn ${extra.dot ? 'x' : ''}`
      : kind === 'badge' ? 'gta-tb'
      : `gta-l ${kind === 'water' ? 'water' : ''} r${rank}`;
    if (kind === 'station') {
      const dot = document.createElement('i');
      if (extra.colour) dot.style.borderColor = extra.colour;
      const nm = document.createElement('span');
      nm.textContent = text;
      el.append(dot, nm);
    } else el.textContent = text;
    el.setAttribute('aria-hidden', 'true');
    this.host.prepend(el); // under every other label
    const dir = angle != null ? new THREE.Vector3(Math.cos((angle * Math.PI) / 180), 0, -Math.sin((angle * Math.PI) / 180)) : null;
    this.labels.push({ name: text, rank, kind, p, dir, el, a: 0, op: -1, ...extra });
  }

  private build(features: Feature[], origin: LatLng) {
    this.clear();
    const loc = (c: number[]) => { const l = toLocal(origin, { lat: c[1], lng: c[0] }); return new THREE.Vector3(l.x, 0, l.z); };
    const flat = (r: Ring) => r.map((c) => { const l = loc(c); return new THREE.Vector2(l.x, -l.z); });
    const lineSets = (f: Feature): Ring[] => (f.geometry.type === 'LineString' ? [f.geometry.coordinates as Ring] : f.geometry.type === 'MultiLineString' ? (f.geometry.coordinates as Ring[]) : []);
    const pts = (r: Ring) => r.map(loc);
    const water: THREE.Shape[] = [], parks: THREE.Shape[] = [];
    const shore: number[] = [], boundary: number[] = [], minor: number[] = [];
    const ground = new Ribbons(), hw = new Ribbons(), rail = new Ribbons(), streets = new Ribbons(), tram = new Ribbons();
    const casing = new Ribbons(), subway = new Ribbons();
    const hair = (arr: number[], r: Ring) => { let prev: THREE.Vector3 | null = null; for (const c of r) { const p = loc(c); if (prev) arr.push(prev.x, 0, prev.z, p.x, 0, p.z); prev = p; } };
    const point = (f: Feature) => loc(f.geometry.coordinates as number[]);
    for (const f of features) {
      const k = f.properties.kind;
      if (k === 'water' && f.geometry.type === 'Polygon') {
        const rings = f.geometry.coordinates as Ring[];
        const shape = new THREE.Shape(flat(rings[0]));
        for (const h of rings.slice(1)) shape.holes.push(new THREE.Path(flat(h)));
        water.push(shape);
        // the shore line: what makes the map read as Toronto at a glance (the ring's closing edges
        // run out past the map's box: they are not shore)
        for (const r of rings) for (let i = 1; i < r.length; i++) {
          const outside = (c: number[]) => c[1] < 43.19 || c[0] > -78.64 || c[0] < -80.11;
          if (outside(r[i - 1]) || outside(r[i])) continue;
          const a = loc(r[i - 1]), b = loc(r[i]);
          shore.push(a.x, 0, a.z, b.x, 0, b.z);
        }
      } else if (k === 'park' && f.geometry.type === 'MultiPolygon') {
        for (const poly of f.geometry.coordinates as Ring[][]) parks.push(new THREE.Shape(flat(poly[0])));
      } else if (k === 'shore') for (const r of lineSets(f)) hair(shore, r);
      else if (k === 'boundary') for (const r of lineSets(f)) hair(boundary, r);
      else if (k === 'river') for (const r of lineSets(f)) ground.line(pts(r), RIVER, 1.6);
      else if (k === 'highway') {
        if (f.properties.major) for (const r of lineSets(f)) hw.line(pts(r), ROAD, 2.2);
        else for (const r of lineSets(f)) hair(minor, r);
      } else if (k === 'rail') for (const r of lineSets(f)) rail.line(pts(r), GO, 1.2);
      else if (k === 'subway') {
        // one quiet grey for every line: the city's colour is the accent, not the transit map
        for (const r of lineSets(f)) { const p = pts(r); casing.line(p, SUBWAY_CASE, 3.6); subway.line(p, SUBWAY, 2.2); }
      } else if (k === 'tram') for (const r of lineSets(f)) tram.line(pts(r), TRAM, 1.0);
      else if (k === 'street') for (const r of lineSets(f)) streets.line(pts(r), STREET, 1.8);
      else if (k === 'place' && f.geometry.type === 'Point') this.label('place', f.properties.name ?? '', f.properties.rank ?? 3, point(f));
      else if (k === 'water-label' && f.geometry.type === 'Point') this.label('water', f.properties.name ?? '', 1, point(f));
      else if (k === 'shield' && f.geometry.type === 'Point') this.label('shield', f.properties.ref ?? '', /^(401|404|DVP|427|QEW|400|407|Gardiner)$/.test(f.properties.ref ?? '') ? 2 : 3, point(f));
      else if (k === 'street-label' && f.geometry.type === 'Point') this.label('street', f.properties.name ?? '', 4, point(f), f.properties.angle ?? 0);
      else if (k === 'station' && f.geometry.type === 'Point') {
        this.label('station', f.properties.name ?? '', f.properties.interchange ? 1 : 2, point(f), undefined, { dot: !!f.properties.interchange, colour: f.properties.interchange ? '#8d8983' : '#b3aea7' });
      } else if (k === 'tram-badge' && f.geometry.type === 'Point') this.label('badge', f.properties.ref ?? '', 5, point(f));
    }
    // the freeways step back inside the detailed area, where the buildings carry the city
    const away = smoothstep(this.inner.mul(0.85), this.inner, length(positionWorld.xz));
    const coarse = this.coreMask();
    this.fill(this.group, parks, PARK, this.fade.mul(0.7).mul(coarse), 1.5, 0);
    this.fill(this.group, water, WATER, this.fade.mul(0.96).mul(coarse), 3, 0, true);
    const hairline = (arr: number[], colour: string, opacity: THREE.Node, y: number) => {
      if (!arr.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      const m = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
      m.colorNode = color(colour);
      m.opacityNode = opacity;
      const l = new THREE.LineSegments(g, m);
      l.position.y = lift(y);
      this.group.add(l);
    };
    hairline(boundary, BOUNDARY, this.fade.mul(0.75), 5);
    hairline(shore, SHORE, this.fade.mul(0.9).mul(coarse), 6);
    hairline(minor, ROAD_MINOR, this.fade.mul(away.mul(0.6).add(0.2)).mul(0.8).mul(coarse), 7);
    this.ribbon(this.group, ground, this.fade.mul(0.95).mul(coarse), 4, 1);
    // the downtown grid of the overview gives way to the core's full network
    this.ribbon(this.group, streets, this.fade.mul(this.seeStreets).mul(0.9).mul(float(1).sub(this.seeCore)), 7, 1);
    this.ribbon(this.group, hw, this.fade.mul(away.mul(0.7).add(0.3)).mul(coarse), 8, 2);
    // GO rail stays quieter than the subway
    this.ribbon(this.group, rail, this.fade.mul(this.seeRail).mul(0.6).mul(coarse), 9, 3);
    this.ribbon(this.group, tram, this.fade.mul(this.seeTram).mul(0.85), 10, 4);
    this.ribbon(this.group, casing, this.fade.mul(this.seeSubway).mul(0.9), 11, 5);
    this.ribbon(this.group, subway, this.fade.mul(this.seeSubway), 12, 6);
    this.group.add(this.coreGroup);
  }

  private buildCore(core: Core, origin: LatLng) {
    const dec = (a: number[]) => {
      const out: THREE.Vector3[] = [];
      let x = 0, y = 0;
      for (let i = 0; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; const l = toLocal(origin, { lat: y / 1e5, lng: x / 1e5 }); out.push(new THREE.Vector3(l.x, 0, l.z)); }
      return out;
    };
    const shape = (a: number[]) => new THREE.Shape(dec(a).map((p) => new THREE.Vector2(p.x, -p.z)));
    // the box, for the overview's mask
    const sw = toLocal(origin, { lat: core.box.s, lng: core.box.w }), ne = toLocal(origin, { lat: core.box.n, lng: core.box.e });
    this.coreBox.x0.value = Math.min(sw.x, ne.x); this.coreBox.x1.value = Math.max(sw.x, ne.x);
    this.coreBox.z0.value = Math.min(sw.z, ne.z); this.coreBox.z1.value = Math.max(sw.z, ne.z);
    const show = this.fade.mul(this.seeCore);
    // water: the lake inside the box, the islands as holes
    if (core.water.length) {
      const lake = shape(core.water[0]);
      for (const h of core.water.slice(1)) lake.holes.push(new THREE.Path(dec(h).map((p) => new THREE.Vector2(p.x, -p.z))));
      this.fill(this.coreGroup, [lake], WATER, show.mul(0.96), 3, 0, true);
      const edge = new Ribbons();
      for (const r of core.water) edge.line(dec(r), SHORE, 1);
      this.ribbon(this.coreGroup, edge, show.mul(0.55), 3.4, 1);
    }
    this.fill(this.coreGroup, core.green.map(shape), GREEN, show.mul(0.75), 1.6, 0);
    const rivers = new Ribbons(); for (const l of core.rivers) rivers.line(dec(l), RIVER, 1.3);
    this.ribbon(this.coreGroup, rivers, show.mul(0.9), 3.6, 1);
    const rail = new Ribbons(); for (const l of core.rail) rail.line(dec(l), RAIL, 1);
    this.ribbon(this.coreGroup, rail, show.mul(this.seeSecondary.mul(0.4).add(0.35)), 5, 2);
    // streets, quietest first: each class fades in as you come down
    const cls: [string, THREE.Node<'float'>, number][] = [
      ['minor', this.seeMinor.mul(0.85), 5.5], ['link', this.seeTertiary.mul(0.8), 5.8], ['tertiary', this.seeTertiary, 6], ['secondary', this.seeSecondary, 6.2], ['primary', float(1), 6.4], ['motorway', float(1), 6.6],
    ];
    for (const [k, see, y] of cls) {
      const r = new Ribbons();
      for (const l of core.streets[k] ?? []) r.line(dec(l), ST[k], ST_PX[k]);
      this.ribbon(this.coreGroup, r, show.mul(see as never), y, 2);
    }
    for (const [name, rank, x, y, angle] of core.labels) {
      const l = toLocal(origin, { lat: y / 1e5, lng: x / 1e5 });
      this.label('core-street', name, rank, new THREE.Vector3(l.x, 0, l.z), angle);
    }
  }

  private clear() {
    for (const o of [...this.group.children, ...this.coreGroup.children]) {
      if (o === this.coreGroup) continue;
      o.removeFromParent();
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    }
    for (const p of this.labels) p.el.remove();
    this.labels = [];
  }

  tick(on: boolean, dt: number) {
    const f = this.fade.value as number;
    this.fade.value = f + ((on ? 1 : 0) - f) * Math.min(1, dt * 4);
    this.group.visible = (this.fade.value as number) > 0.01;
    // the core eases in once it has arrived
    const want = this.coreState === 'ready' ? this.coreWant : 0;
    const c = this.seeCore.value as number;
    this.seeCore.value = c + (want - c) * Math.min(1, dt * 3);
  }
  private coreWant = 0;

  /**
   * Labels on the ground: towns (the big ones from the whole-GTA height, smaller as you come down),
   * freeway shields, subway stations, streetcar route numbers, and closer in the street names along
   * their streets (arterials first). They give way to panels, room labels, the city layer's DOM and
   * each other.
   */
  draw(project: (v: THREE.Vector3) => { x: number; y: number; ok: boolean }, camDist: number, chrome: Rect[], placed: Rect[], top: number, unitsPerPx = camDist / 900) {
    const fade = this.fade.value as number;
    const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    this.upp.value = unitsPerPx;
    this.seeRail.value = ss(170000, 70000, camDist);
    this.seeSubway.value = ss(110000, 40000, camDist);
    this.seeTram.value = ss(45000, 22000, camDist);
    this.seeStreets.value = ss(18000, 9000, camDist);
    // the core: fetched below ~30 km, in from ~26 km, each street class in turn as you come down
    if (fade > 0.5 && camDist < 32000) this.loadCore();
    this.coreWant = ss(28000, 16000, camDist);
    this.seeSecondary.value = ss(22000, 11000, camDist);
    this.seeTertiary.value = ss(14000, 7000, camDist);
    this.seeMinor.value = ss(9000, 4500, camDist);
    const core = (this.seeCore.value as number) > 0.3;
    const W = innerWidth, H = innerHeight;
    const clash = (r: Rect, set: Rect[], pad: number) => set.some((p) => r[0] < p[0] + p[2] + pad && p[0] < r[0] + r[2] + pad && r[1] < p[1] + p[3] + pad && p[1] < r[1] + r[3] + pad);
    const taken: Rect[] = [];
    // when each kind shows (camera distance): towns rank 1 always, 2 from the whole GTA, 3 below
    // ~140 km, none at street level; shields; stations (names closer than dots); streetcar numbers;
    // the overview's downtown names until the core takes over, then the core's by rank
    const reach = (l: Label): number => {
      switch (l.kind) {
        case 'street': return !core && camDist < 2400 ? 1 : 0;
        case 'core-street': return core && camDist < (l.rank === 1 ? 3000 : l.rank === 2 ? 2000 : 1300) ? 1 : 0;
        case 'shield': return camDist > 1500 && camDist < 5000 ? 1 : 0; // only close in: from higher up they are noise
        case 'station': return camDist < 2600 ? 1 : 0;
        case 'badge': return 0; // streetcar route numbers stay off: they were the loudest red on the map
        default: return camDist > 2500 && camDist < (l.rank === 1 ? Infinity : l.rank === 2 ? 320000 : 140000) ? 1 : 0;
      }
    };
    // priority: towns, then interchanges, freeways, stations, streetcar numbers, arterials, collectors
    const order = (l: Label) => {
      switch (l.kind) {
        case 'place': case 'water': return l.rank;
        case 'station': return l.rank === 1 ? 2.2 : 4;
        case 'shield': return 2.5 + (l.rank - 2);
        case 'badge': return 4.5;
        case 'core-street': return 5 + l.rank;
        default: return 5;
      }
    };
    if (this.sorted !== this.labels.length) { this.labels.sort((a, b) => order(a) - order(b)); this.sorted = this.labels.length; }
    // a station's name shows closer than its dot (interchanges a little further out)
    const stationNames = (l: Label) => camDist < (l.rank === 1 ? 2600 : 1600);
    for (const l of this.labels) {
      let want = fade > 0.05 ? reach(l) : 0;
      if (!want && l.a < 0.01) { if (l.op !== 0) { l.el.style.opacity = '0'; l.op = 0; } l.a = 0; continue; }
      let r: Rect | null = null;
      let rot = 0;
      let named = true;
      if (want) {
        const p = project(this.v.copy(l.p));
        if (!p.ok || p.x < -200 || p.x > W + 200 || p.y < -100 || p.y > H + 100) want = 0;
        else {
          const isStreet = l.kind === 'street' || l.kind === 'core-street';
          const w = l.kind === 'shield' ? l.name.length * 7 + 14 : l.kind === 'badge' ? l.name.length * 6.5 + 10 : isStreet ? l.name.length * 6 + 8 : l.kind === 'station' ? 10 : l.name.length * (l.rank === 1 ? 8.6 : 7.2) + 8;
          const h = l.kind === 'shield' ? 18 : l.kind === 'station' ? 10 : 16;
          r = [p.x - w / 2, p.y - h / 2, w, h];
          if (isStreet && l.dir) {
            const q = project(this.v2.copy(l.p).addScaledVector(l.dir, 50));
            rot = (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI;
            if (rot > 90) rot -= 180; else if (rot < -90) rot += 180;
            // a rotated name takes a square-ish box for the clash test
            const s = Math.max(w * Math.abs(Math.cos((rot * Math.PI) / 180)), 14), t = Math.max(w * Math.abs(Math.sin((rot * Math.PI) / 180)), 14);
            r = [p.x - s / 2, p.y - t / 2, s, t];
          }
          if (r[0] < 4 || r[0] + r[2] > W - 4 || r[1] < top || r[1] + r[3] > H - 90 || clash(r, chrome, 6) || clash(r, placed, 0) || clash(r, taken, l.kind === 'shield' ? 10 : isStreet ? 6 : 3)) want = 0;
          else if (l.kind === 'station') {
            // the dot is placed; the name beside it only where it fits
            taken.push(r);
            const nr: Rect = [p.x + 8, p.y - 8, l.name.length * 6.4 + 6, 16];
            named = stationNames(l) && !clash(nr, chrome, 6) && !clash(nr, placed, 0) && !clash(nr, taken, 3) && nr[0] + nr[2] < W - 4;
            if (named) taken.push(nr);
          }
        }
      }
      l.a += (want - l.a) * 0.18;
      if (want && r) {
        if (l.kind !== 'station') taken.push(r);
        const cx = r[0] + r[2] / 2, cy = r[1] + r[3] / 2;
        l.el.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) translate(-50%, -50%)${rot ? ` rotate(${rot.toFixed(1)}deg)` : ''}`;
        if (l.kind === 'station') l.el.classList.toggle('named', named);
      }
      const op = Math.round(l.a * fade * 100) / 100;
      if (op !== l.op) { l.el.style.opacity = String(op); l.op = op; }
    }
  }
  private sorted = -1;

  dispose() {
    this.clear();
    this.group.removeFromParent();
  }
}
