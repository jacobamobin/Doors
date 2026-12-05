/**
 * The Greater Toronto Area under the city view, from OpenStreetMap (© OpenStreetMap contributors):
 * Lake Ontario with the Toronto Islands, the freeways with their shields, the main rivers, the big
 * parks, municipal boundaries, and closer in the TTC subway, GO rail and the downtown street grid.
 * One static GeoJSON in /public/geo, built by scripts/osm-geography.mts; no tiles are fetched.
 * Lines that must read at every height (freeways, rivers, transit, streets) are ribbons kept a
 * constant width on screen; the faint ones (boundaries, minor roads) are hairlines.
 */
import * as THREE from 'three/webgpu';
import { attribute, length, positionLocal, positionWorld, smoothstep, uniform, vec3 } from 'three/tsl';
import { toLocal, type LatLng } from './projection';

type Rect = [number, number, number, number];
type Ring = number[][];
interface Feature {
  properties: { kind: string; name?: string; ref?: string; rank?: number; major?: boolean; colour?: string; line?: string; angle?: number };
  geometry: { type: string; coordinates: unknown };
}
interface Label { name: string; rank: number; kind: 'place' | 'water' | 'shield' | 'street'; p: THREE.Vector3; dir: THREE.Vector3 | null; el: HTMLDivElement; a: number }

const WATER = '#cddbe3';
const SHORE = '#93aab8';
const PARK = '#d3e2c4';
const RIVER = '#a3bfcf';
const BOUNDARY = '#bfb2c9';
const ROAD = '#b19e86';
const ROAD_MINOR = '#c2b6a6';
const STREET = '#bcae9c';
const GO = '#3f8f46';

/** lines of one kind, gathered as segments */
class Ribbons {
  pos: number[] = []; off: number[] = []; col: number[] = []; w: number[] = []; idx: number[] = [];
  private c = new THREE.Color();
  add(a: THREE.Vector3, b: THREE.Vector3, colour: string, px: number) {
    const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz);
    if (L < 1e-6) return;
    const nx = -dz / L, nz = dx / L;
    const i = this.pos.length / 3;
    this.c.set(colour);
    for (const [p, s] of [[a, 1], [a, -1], [b, 1], [b, -1]] as [THREE.Vector3, number][]) {
      this.pos.push(p.x, 0, p.z); this.off.push(nx * s, nz * s); this.col.push(this.c.r, this.c.g, this.c.b); this.w.push(px);
    }
    this.idx.push(i, i + 2, i + 1, i + 1, i + 2, i + 3);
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
  private seeStreets = uniform(0);
  private labels: Label[] = [];
  private loading: Promise<void> | null = null;
  private builtFor: LatLng | null = null;
  private v = new THREE.Vector3();
  private v2 = new THREE.Vector3();

  constructor(scene: THREE.Scene, private host: HTMLElement, inner: number) {
    this.inner.value = inner;
    this.group.visible = false;
    scene.add(this.group);
  }

  /** Build the map round `origin` (once per origin; the GeoJSON is fetched once). */
  load(origin: LatLng) {
    if (this.builtFor && this.builtFor.lat === origin.lat && this.builtFor.lng === origin.lng) return;
    this.builtFor = origin;
    this.loading = (async () => {
      const res = await fetch('/geo/gta.json');
      if (!res.ok) throw new Error(`gta ${res.status}`);
      const fc = (await res.json()) as { features: Feature[] };
      if (this.builtFor !== origin) return;
      this.build(fc.features, origin);
    })().catch((e) => { console.warn('gta map unavailable', e); this.builtFor = null; });
  }

  private build(features: Feature[], origin: LatLng) {
    this.clear();
    const loc = (c: number[]) => { const l = toLocal(origin, { lat: c[1], lng: c[0] }); return new THREE.Vector3(l.x, 0, l.z); };
    const flat = (r: Ring) => r.map((c) => { const l = loc(c); return new THREE.Vector2(l.x, -l.z); });
    const lineSets = (f: Feature): Ring[] => (f.geometry.type === 'LineString' ? [f.geometry.coordinates as Ring] : f.geometry.type === 'MultiLineString' ? (f.geometry.coordinates as Ring[]) : []);
    const water: THREE.Shape[] = [], parks: THREE.Shape[] = [];
    const shore: number[] = [], boundary: number[] = [], minor: number[] = [];
    const ground = new Ribbons(), hw = new Ribbons(), rail = new Ribbons(), subway = new Ribbons(), streets = new Ribbons();
    const segs = (r: Ring, fn: (a: THREE.Vector3, b: THREE.Vector3) => void) => { let prev: THREE.Vector3 | null = null; for (const c of r) { const p = loc(c); if (prev) fn(prev, p); prev = p; } };
    const hair = (arr: number[]) => (a: THREE.Vector3, b: THREE.Vector3) => arr.push(a.x, 0, a.z, b.x, 0, b.z);
    const label = (f: Feature, kind: Label['kind'], text: string, rank: number) => {
      const p = loc(f.geometry.coordinates as number[]);
      const el = document.createElement('div');
      el.className = kind === 'shield' ? `gta-sh ${/^\d/.test(text) ? '' : 'named'}` : kind === 'street' ? 'gta-st' : `gta-l ${kind === 'water' ? 'water' : ''} r${rank}`;
      el.textContent = text;
      el.setAttribute('aria-hidden', 'true');
      this.host.prepend(el); // under every other label
      let dir: THREE.Vector3 | null = null;
      if (kind === 'street') { const a = ((f.properties.angle ?? 0) * Math.PI) / 180; dir = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a)); }
      this.labels.push({ name: text, rank, kind, p, dir, el, a: 0 });
    };
    for (const f of features) {
      const k = f.properties.kind;
      if (k === 'water' && f.geometry.type === 'Polygon') {
        const rings = f.geometry.coordinates as Ring[];
        const shape = new THREE.Shape(flat(rings[0]));
        for (const h of rings.slice(1)) shape.holes.push(new THREE.Path(flat(h)));
        water.push(shape);
        // the shore line: what makes the map read as Toronto at a glance (the far side of the
        // closing ring, out in the lake, is not shore)
        for (const r of rings) for (let i = 1; i < r.length; i++) {
          // the ring's closing edges run out past the map's box: they are not shore
          const outside = (c: number[]) => c[1] < 43.19 || c[0] > -78.64 || c[0] < -80.11;
          if (outside(r[i - 1]) || outside(r[i])) continue;
          const a = loc(r[i - 1]), b = loc(r[i]);
          shore.push(a.x, 0, a.z, b.x, 0, b.z);
        }
      } else if (k === 'park' && f.geometry.type === 'MultiPolygon') {
        for (const poly of f.geometry.coordinates as Ring[][]) parks.push(new THREE.Shape(flat(poly[0])));
      } else if (k === 'shore') for (const r of lineSets(f)) segs(r, hair(shore));
      else if (k === 'boundary') for (const r of lineSets(f)) segs(r, hair(boundary));
      else if (k === 'river') for (const r of lineSets(f)) segs(r, (a, b) => ground.add(a, b, RIVER, 1.6));
      else if (k === 'highway') {
        if (f.properties.major) for (const r of lineSets(f)) segs(r, (a, b) => hw.add(a, b, ROAD, 2.2));
        else for (const r of lineSets(f)) segs(r, hair(minor));
      } else if (k === 'rail') for (const r of lineSets(f)) segs(r, (a, b) => rail.add(a, b, GO, 1.5));
      else if (k === 'subway') for (const r of lineSets(f)) segs(r, (a, b) => subway.add(a, b, f.properties.colour ?? '#888888', 2.6));
      else if (k === 'street') for (const r of lineSets(f)) segs(r, (a, b) => streets.add(a, b, STREET, 1.8));
      else if (k === 'place' && f.geometry.type === 'Point') label(f, 'place', f.properties.name ?? '', f.properties.rank ?? 3);
      else if (k === 'water-label' && f.geometry.type === 'Point') label(f, 'water', f.properties.name ?? '', 1);
      else if (k === 'shield' && f.geometry.type === 'Point') label(f, 'shield', f.properties.ref ?? '', /^(401|404|DVP|427|QEW|400|407|Gardiner)$/.test(f.properties.ref ?? '') ? 2 : 3);
      else if (k === 'street-label' && f.geometry.type === 'Point') label(f, 'street', f.properties.name ?? '', 4);
    }
    // the freeways step back inside the detailed area, where the buildings carry the city
    const away = smoothstep(this.inner.mul(0.85), this.inner, length(positionWorld.xz));
    const fill = (shapes: THREE.Shape[], colour: string, opacity: number, y: number, order: number) => {
      if (!shapes.length) return;
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
      m.color = new THREE.Color(colour);
      m.opacityNode = this.fade.mul(opacity);
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shapes, 4).rotateX(-Math.PI / 2), m);
      mesh.position.y = y;
      mesh.renderOrder = order;
      this.group.add(mesh);
    };
    fill(parks, PARK, 0.7, 1.5, 0);
    fill(water, WATER, 0.96, 3, 0);
    const hairline = (arr: number[], colour: string, opacity: THREE.Node, y: number) => {
      if (!arr.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
      const m = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false });
      m.color = new THREE.Color(colour);
      m.opacityNode = opacity;
      const l = new THREE.LineSegments(g, m);
      l.position.y = y;
      this.group.add(l);
    };
    hairline(boundary, BOUNDARY, this.fade.mul(0.75), 5);
    hairline(shore, SHORE, this.fade.mul(0.9), 6);
    hairline(minor, ROAD_MINOR, this.fade.mul(away.mul(0.6).add(0.2)).mul(0.8), 7);
    const ribbon = (r: Ribbons, opacity: THREE.Node, y: number, order: number) => {
      if (r.empty) return;
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
      const off = attribute('off', 'vec2');
      m.positionNode = positionLocal.add(vec3(off.x, 0, off.y).mul(attribute('w', 'float').mul(this.upp).mul(0.5)));
      m.colorNode = attribute('color', 'vec3');
      m.opacityNode = opacity;
      const mesh = new THREE.Mesh(r.geometry(), m);
      mesh.position.y = y;
      mesh.renderOrder = order;
      mesh.frustumCulled = false;
      this.group.add(mesh);
    };
    ribbon(ground, this.fade.mul(0.95), 4, 1);
    ribbon(streets, this.fade.mul(this.seeStreets).mul(0.9), 7, 1);
    ribbon(hw, this.fade.mul(away.mul(0.7).add(0.3)), 8, 2);
    ribbon(rail, this.fade.mul(this.seeRail).mul(0.85), 9, 3);
    ribbon(subway, this.fade.mul(this.seeSubway), 10, 4);
  }

  private clear() {
    for (const o of [...this.group.children]) {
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
  }

  /**
   * Labels on the ground: towns (the big ones from the whole-GTA height, smaller as you come down),
   * freeway shields, and closer in the downtown street names along their streets. They give way to
   * panels, room labels, the city layer's DOM and each other.
   */
  draw(project: (v: THREE.Vector3) => { x: number; y: number; ok: boolean }, camDist: number, chrome: Rect[], placed: Rect[], top: number, unitsPerPx = camDist / 900) {
    const fade = this.fade.value as number;
    const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    this.upp.value = unitsPerPx;
    this.seeRail.value = ss(170000, 70000, camDist);
    this.seeSubway.value = ss(90000, 30000, camDist);
    this.seeStreets.value = ss(18000, 9000, camDist);
    const W = innerWidth, H = innerHeight;
    const clash = (r: Rect, set: Rect[], pad: number) => set.some((p) => r[0] < p[0] + p[2] + pad && p[0] < r[0] + r[2] + pad && r[1] < p[1] + p[3] + pad && p[1] < r[1] + r[3] + pad);
    const taken: Rect[] = [];
    // towns: rank 1 always, rank 2 from the whole-GTA height, rank 3 below ~140 km; none at street
    // level. Shields: the big freeways from the whole GTA, the rest closer. Streets below ~9 km.
    const reach = (l: Label) =>
      l.kind === 'street' ? (camDist < 9000 ? 1 : 0)
      : l.kind === 'shield' ? (camDist > 6000 && camDist < (l.rank === 2 ? 320000 : 140000) ? 1 : 0)
      : camDist > 2500 && camDist < (l.rank === 1 ? Infinity : l.rank === 2 ? 320000 : 140000) ? 1 : 0;
    const order = (l: Label) => (l.kind === 'place' || l.kind === 'water' ? l.rank : l.kind === 'shield' ? 2.5 + (l.rank - 2) : 5);
    for (const l of [...this.labels].sort((a, b) => order(a) - order(b))) {
      let want = fade > 0.05 ? reach(l) : 0;
      let r: Rect | null = null;
      let rot = 0;
      if (want) {
        const p = project(this.v.copy(l.p));
        const w = l.kind === 'shield' ? l.name.length * 7 + 14 : l.kind === 'street' ? l.name.length * 6.2 + 8 : l.name.length * (l.rank === 1 ? 8.6 : 7.2) + 8;
        const h = l.kind === 'shield' ? 18 : 16;
        r = [p.x - w / 2, p.y - h / 2, w, h];
        if (l.kind === 'street' && l.dir) {
          const q = project(this.v2.copy(l.p).addScaledVector(l.dir, 50));
          rot = (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI;
          if (rot > 90) rot -= 180; else if (rot < -90) rot += 180;
          // a rotated name takes a square-ish box for the clash test
          const s = Math.max(w * Math.abs(Math.cos((rot * Math.PI) / 180)), 16), t = Math.max(w * Math.abs(Math.sin((rot * Math.PI) / 180)), 16);
          r = [p.x - s / 2, p.y - t / 2, s, t];
        }
        if (!p.ok || r[0] < 4 || r[0] + r[2] > W - 4 || r[1] < top || r[1] + r[3] > H - 90 || clash(r, chrome, 6) || clash(r, placed, 0) || clash(r, taken, l.kind === 'shield' ? 10 : 4)) want = 0;
      }
      l.a += (want - l.a) * 0.18;
      if (want && r) {
        taken.push(r);
        const cx = r[0] + r[2] / 2, cy = r[1] + r[3] / 2;
        l.el.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) translate(-50%, -50%)${rot ? ` rotate(${rot.toFixed(1)}deg)` : ''}`;
      }
      l.el.style.opacity = (l.a * fade).toFixed(3);
    }
  }

  dispose() {
    this.clear();
    this.group.removeFromParent();
  }
}
