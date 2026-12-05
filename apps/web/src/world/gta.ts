/**
 * The Greater Toronto Area under the city view: Lake Ontario as a soft water plane, the freeways as
 * faint lines and the towns as quiet ground labels, so the map reads as Toronto from Burlington to
 * Oshawa. Static geometry from a small hand-simplified GeoJSON in /public/geo; no tiles are fetched.
 * Inside the detailed area round the user the freeways step back for the buildings.
 */
import * as THREE from 'three/webgpu';
import { length, positionWorld, smoothstep, uniform } from 'three/tsl';
import { toLocal, type LatLng } from './projection';

type Rect = [number, number, number, number];
interface Feature {
  properties: { kind: string; name?: string; ref?: string; rank?: number };
  geometry: { type: string; coordinates: unknown };
}
interface Place { name: string; rank: number; water: boolean; p: THREE.Vector3; el: HTMLDivElement; a: number }

const WATER = '#d3dee4';
const ROAD = '#a39a8e';
const SHORE = '#9fb3bf';

export class GtaMap {
  readonly group = new THREE.Group();
  private fade = uniform(0);
  /** the detailed (buildings) area's radius round the origin, where the freeways step back */
  private inner = uniform(1400);
  private places: Place[] = [];
  private loading: Promise<void> | null = null;
  private builtFor: LatLng | null = null;
  private v = new THREE.Vector3();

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
    const loc = (c: number[]) => toLocal(origin, { lat: c[1], lng: c[0] });
    // water: shapes in the xy plane, laid on the ground (x, -y) -> (x, z)
    const shapes: THREE.Shape[] = [];
    const roads: number[] = [];
    const shore: number[] = [];
    for (const f of features) {
      const k = f.properties.kind;
      if (k === 'water' && f.geometry.type === 'Polygon') {
        const rings = f.geometry.coordinates as number[][][];
        const pts = (r: number[][]) => r.map((c) => { const l = loc(c); return new THREE.Vector2(l.x, -l.z); });
        const shape = new THREE.Shape(pts(rings[0]));
        // the shore line: what makes the map read as Toronto at a glance
        for (const r of rings) for (let i = 1; i < r.length; i++) {
          const a = loc(r[i - 1]), b = loc(r[i]);
          shore.push(a.x, 0, a.z, b.x, 0, b.z);
        }
        for (const h of rings.slice(1)) shape.holes.push(new THREE.Path(pts(h)));
        shapes.push(shape);
      } else if (k === 'highway' && f.geometry.type === 'LineString') {
        const cs = f.geometry.coordinates as number[][];
        for (let i = 1; i < cs.length; i++) {
          const a = loc(cs[i - 1]), b = loc(cs[i]);
          roads.push(a.x, 0, a.z, b.x, 0, b.z);
        }
      } else if ((k === 'place' || k === 'water-label') && f.geometry.type === 'Point') {
        const l = loc(f.geometry.coordinates as number[]);
        const el = document.createElement('div');
        el.className = `gta-l ${k === 'water-label' ? 'water' : ''} r${f.properties.rank ?? 3}`;
        el.textContent = f.properties.name ?? '';
        el.setAttribute('aria-hidden', 'true');
        this.host.prepend(el); // under every other label
        this.places.push({ name: f.properties.name ?? '', rank: f.properties.rank ?? 3, water: k === 'water-label', p: new THREE.Vector3(l.x, 0, l.z), el, a: 0 });
      }
    }
    // the freeways step back inside the detailed area, where the buildings carry the city
    const away = smoothstep(this.inner.mul(0.85), this.inner, length(positionWorld.xz));
    if (shapes.length) {
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
      m.color = new THREE.Color(WATER);
      m.opacityNode = this.fade.mul(0.96);
      const geo = new THREE.ShapeGeometry(shapes, 4).rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.y = 3;
      mesh.renderOrder = 0;
      this.group.add(mesh);
    }
    if (roads.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(roads, 3));
      const m = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false });
      m.color = new THREE.Color(ROAD);
      m.opacityNode = this.fade.mul(away.mul(0.75).add(0.25)).mul(0.95);
      const lines = new THREE.LineSegments(g, m);
      lines.position.y = 8;
      lines.renderOrder = 0;
      this.group.add(lines);
    }
    if (shore.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(shore, 3));
      const m = new THREE.LineBasicNodeMaterial({ transparent: true, depthWrite: false });
      m.color = new THREE.Color(SHORE);
      m.opacityNode = this.fade.mul(0.9);
      const lines = new THREE.LineSegments(g, m);
      lines.position.y = 6;
      this.group.add(lines);
    }
  }

  private clear() {
    for (const o of [...this.group.children]) {
      o.removeFromParent();
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    }
    for (const p of this.places) p.el.remove();
    this.places = [];
  }

  tick(on: boolean, dt: number) {
    const f = this.fade.value as number;
    this.fade.value = f + ((on ? 1 : 0) - f) * Math.min(1, dt * 4);
    this.group.visible = (this.fade.value as number) > 0.01;
  }

  /**
   * Town names on the ground: the big ones from the whole-GTA height, smaller ones as you come
   * down, none at street level. They are quiet and give way to panels, room labels and city DOM.
   */
  draw(project: (v: THREE.Vector3) => { x: number; y: number; ok: boolean }, camDist: number, chrome: Rect[], placed: Rect[], top: number) {
    const fade = this.fade.value as number;
    const W = innerWidth, H = innerHeight;
    const clash = (r: Rect, set: Rect[], pad: number) => set.some((p) => r[0] < p[0] + p[2] + pad && p[0] < r[0] + r[2] + pad && r[1] < p[1] + p[3] + pad && p[1] < r[1] + r[3] + pad);
    const taken: Rect[] = [];
    // rank 1 always, rank 2 from the whole-GTA height down, rank 3 below ~90 km; none under 2.5 km
    const reach = (rank: number) => (rank === 1 ? Infinity : rank === 2 ? 300000 : 90000);
    for (const pl of [...this.places].sort((a, b) => a.rank - b.rank)) {
      let want = fade > 0.05 && camDist < reach(pl.rank) && camDist > 2500 ? 1 : 0;
      let r: Rect | null = null;
      if (want) {
        const p = project(this.v.copy(pl.p));
        const w = pl.name.length * (pl.rank === 1 ? 8.4 : 7) + 8, h = 18;
        r = [p.x - w / 2, p.y - h / 2, w, h];
        if (!p.ok || r[0] < 4 || r[0] + w > W - 4 || r[1] < top || r[1] + h > H - 90 || clash(r, chrome, 6) || clash(r, placed, 0) || clash(r, taken, 4)) want = 0;
      }
      pl.a += (want - pl.a) * 0.18;
      if (want && r) {
        taken.push(r);
        pl.el.style.transform = `translate3d(${r[0].toFixed(1)}px, ${r[1].toFixed(1)}px, 0)`;
      }
      pl.el.style.opacity = (pl.a * fade).toFixed(3);
    }
  }

  dispose() {
    this.clear();
    this.group.removeFromParent();
  }
}
