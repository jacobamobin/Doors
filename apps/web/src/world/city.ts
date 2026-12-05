/**
 * The city layer: every Toronto tech event as a quiet glass bead at its venue, lighter than your own
 * rooms. One instanced mesh for all beads (and one for their stalks), clustered by venue, so a
 * thousand events cost two draw calls. DOM is a small pool: a count pill for the nearest busy venues
 * and a label for the hovered venue and the nearest few.
 */
import * as THREE from 'three/webgpu';
import { positionLocal, smoothstep, uniform } from 'three/tsl';
import type { CityEvent } from '@/state/city';
import { dry, placeLatLng, type Spot } from './layout';
import type { LatLng } from './projection';

export interface CityCluster {
  key: string;
  spot: Spot;
  events: CityEvent[];
  /** the events standing at the current time cursor, nearest in time first */
  shown: CityEvent[];
  upcoming: boolean;
  mine: boolean;
  /** screen cache */
  sx: number; sy: number; sr: number; depth: number; onScreen: boolean;
  /** 0..1, eased toward 1 when shown */
  a: number; ta: number;
}

const BEAD_Y = 34;
/** world radius of a venue's bead: grows gently with how many events it holds */
const radius = (n: number) => 9 + Math.min(12, Math.sqrt(n) * 2.6);
const MAX = 2048;
const LABELS = 6;
const PILLS = 36;
type Rect = [number, number, number, number];

export class CityLayer {
  readonly group = new THREE.Group();
  private beads: THREE.InstancedMesh;
  private stalks: THREE.InstancedMesh;
  private shadows: THREE.InstancedMesh;
  private fade = uniform(0);
  private clusters: CityCluster[] = [];
  private byKey = new Map<string, CityCluster>();
  private labels: HTMLDivElement[] = [];
  private pills: HTMLButtonElement[] = [];
  private on = false;
  private visible = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private c = new THREE.Color();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();
  hovered: string | null = null;
  onOpen: (e: CityEvent) => void = () => {};

  constructor(scene: THREE.Scene, private host: HTMLElement) {
    const beadM = new THREE.MeshLambertNodeMaterial({ transparent: true, depthWrite: false });
    beadM.opacityNode = this.fade.mul(0.92);
    beadM.emissive = new THREE.Color('#5a5650');
    this.beads = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 12), beadM, MAX);
    const stalkM = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    stalkM.opacityNode = this.fade.mul(0.55);
    this.stalks = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 6, 1, true).translate(0, 0.5, 0), stalkM, MAX);
    // a soft grey disc under each bead, so white glass still reads on the pale ground
    const shM = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, color: '#3c3c44' });
    const rr = positionLocal.xz.length();
    shM.opacityNode = smoothstep(1, 0.2, rr).mul(0.16).mul(this.fade);
    this.shadows = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 32).rotateX(-Math.PI / 2), shM, MAX);
    for (const im of [this.beads, this.stalks, this.shadows]) {
      im.count = 0;
      im.frustumCulled = false;
      im.renderOrder = 2;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    }
    this.beads.setColorAt(0, this.c.set('#ffffff'));
    this.stalks.setColorAt(0, this.c.set('#ffffff'));
    this.group.add(this.shadows, this.stalks, this.beads);
    this.group.visible = false;
    scene.add(this.group);
    for (let i = 0; i < LABELS; i++) {
      const d = document.createElement('div');
      d.className = 'cl';
      d.append(document.createElement('b'), document.createElement('small'));
      host.appendChild(d);
      this.labels.push(d);
    }
    for (let i = 0; i < PILLS; i++) {
      const b = document.createElement('button');
      b.className = 'cl-n';
      b.tabIndex = -1;
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', () => { const k = b.dataset.k; const c = k ? this.byKey.get(k) : null; if (c?.shown[0]) this.onOpen(c.shown[0]); });
      host.appendChild(b);
      this.pills.push(b);
    }
  }

  /** Group events by venue, mapped exactly as rooms are (so a city bead and a room coincide). */
  setEvents(events: CityEvent[], origin: LatLng, wet: (x: number, z: number) => boolean, skipUrls: Set<string>) {
    const old = this.byKey;
    this.byKey = new Map();
    for (const e of events) {
      if (e.lat == null || e.lng == null || skipUrls.has(e.url)) continue;
      const key = `${e.lat.toFixed(4)},${e.lng.toFixed(4)}`;
      let c = this.byKey.get(key);
      if (!c) {
        const prev = old.get(key);
        c = { key, spot: dry(placeLatLng(origin, { lat: e.lat, lng: e.lng }), wet), events: [], shown: [], upcoming: false, mine: false, sx: 0, sy: 0, sr: 0, depth: 0, onScreen: false, a: prev?.a ?? 0, ta: 0 };
        this.byKey.set(key, c);
      }
      c.events.push(e);
    }
    this.clusters = [...this.byKey.values()].slice(0, MAX);
  }

  /** Which events stand at this time cursor (null: all of them, past dim and upcoming bright). */
  setTime(cursor: number | null, now = Date.now()) {
    const at = cursor ?? now;
    for (const c of this.clusters) {
      c.shown = c.events
        .filter((e) => { const t = Date.parse(e.startsAt); return Number.isFinite(t) && (cursor == null || t <= cursor); })
        .sort((a, b) => Math.abs(Date.parse(a.startsAt) - at) - Math.abs(Date.parse(b.startsAt) - at));
      c.upcoming = c.shown.some((e) => { const end = e.endsAt ? Date.parse(e.endsAt) : Date.parse(e.startsAt) + 864e5; return end >= now; });
      c.mine = c.shown.some((e) => e.mine);
      c.ta = c.shown.length ? 1 : 0;
    }
  }

  setOn(on: boolean) {
    this.on = on;
    if (on) this.group.visible = true;
  }

  tick(dt: number) {
    const f = this.fade.value as number;
    const to = this.on ? 1 : 0;
    this.fade.value = f + (to - f) * Math.min(1, dt * 5);
    if (!this.on && (this.fade.value as number) < 0.01) { this.group.visible = false; this.hideDom(); return; }
    let n = 0;
    for (const c of this.clusters) {
      c.a += (c.ta - c.a) * Math.min(1, dt * 6);
      if (c.a < 0.02) continue;
      const k = c.shown.length;
      const r = radius(k) * c.a * (this.hovered === c.key ? 1.3 : 1);
      this.m.compose(this.v.set(c.spot.x, BEAD_Y * c.a, c.spot.z), this.q, this.s.set(r, r, r));
      this.beads.setMatrixAt(n, this.m);
      this.m.compose(this.v.set(c.spot.x, 0, c.spot.z), this.q, this.s.set(1.4, BEAD_Y * c.a, 1.4));
      this.stalks.setMatrixAt(n, this.m);
      this.m.compose(this.v.set(c.spot.x, 0.5, c.spot.z), this.q, this.s.set(r * 1.5, 1, r * 1.5));
      this.shadows.setMatrixAt(n, this.m);
      // upcoming: bright glass; past: a dimmer stone; yours: the accent, as your rooms are
      if (c.mine) this.c.set('#d4552a');
      else if (c.upcoming) this.c.set('#ffffff');
      else this.c.set('#b9b3aa');
      this.beads.setColorAt(n, this.c);
      this.stalks.setColorAt(n, this.c);
      n++;
    }
    this.visible = n;
    this.beads.count = this.stalks.count = this.shadows.count = n;
    this.beads.instanceMatrix.needsUpdate = this.stalks.instanceMatrix.needsUpdate = this.shadows.instanceMatrix.needsUpdate = true;
    if (this.beads.instanceColor) this.beads.instanceColor.needsUpdate = true;
    if (this.stalks.instanceColor) this.stalks.instanceColor.needsUpdate = true;
  }

  private hideDom() {
    for (const l of this.labels) l.style.opacity = '0';
    for (const p of this.pills) { p.style.opacity = '0'; p.style.pointerEvents = 'none'; }
  }

  /** Screen positions, the count pills and the few labels. `placed` holds rects already taken. */
  draw(project: (v: THREE.Vector3) => { x: number; y: number; ok: boolean }, pxPerUnit: (depth: number) => number, chrome: Rect[], placed: Rect[], camPos: THREE.Vector3) {
    const fade = this.fade.value as number;
    if (!this.group.visible || fade < 0.05) { this.hideDom(); return; }
    const W = innerWidth, H = innerHeight;
    const live: CityCluster[] = [];
    for (const c of this.clusters) {
      c.onScreen = false;
      if (c.a < 0.3) continue;
      const p = project(this.v.set(c.spot.x, BEAD_Y, c.spot.z));
      c.sx = p.x; c.sy = p.y;
      c.depth = camPos.distanceTo(this.v);
      c.sr = Math.max(6, radius(c.shown.length) * pxPerUnit(c.depth));
      c.onScreen = p.ok && p.x > -20 && p.x < W + 20 && p.y > 60 && p.y < H + 20;
      if (c.onScreen) live.push(c);
    }
    const clash = (r: Rect, set: Rect[], pad: number) => set.some((p) => r[0] < p[0] + p[2] + pad && p[0] < r[0] + r[2] + pad && r[1] < p[1] + p[3] + pad && p[1] < r[1] + r[3] + pad);
    live.sort((a, b) => (a.key === this.hovered ? -1 : b.key === this.hovered ? 1 : 0) || a.depth - b.depth);
    // labels: hovered first, then the nearest few
    let li = 0;
    for (const c of live) {
      if (li >= LABELS) break;
      if (c.key !== this.hovered && li >= 3) break;
      const e = c.shown[0];
      const l = this.labels[li];
      const w = 180, h = 34;
      // kept on screen: a venue at the edge gets its label pulled in
      const lx = Math.max(8 + w / 2, Math.min(W - 8 - w / 2, c.sx));
      const r: Rect = [lx - w / 2, c.sy - c.sr - h - 8, w, h];
      if (c.key !== this.hovered && (clash(r, placed, 4) || clash(r, chrome, 6) || r[1] < 92)) continue;
      (l.firstChild as HTMLElement).textContent = e.name;
      const more = c.shown.length > 1 ? ` · +${c.shown.length - 1} here` : '';
      (l.lastChild as HTMLElement).textContent = `${fmtDay(e.startsAt)}${more}`;
      l.style.transform = `translate3d(${lx.toFixed(1)}px, ${(c.sy - c.sr - 8).toFixed(1)}px, 0) translate(-50%, -100%)`;
      l.style.opacity = String(Math.min(1, fade));
      l.classList.toggle('past', !c.upcoming);
      placed.push(r);
      li++;
    }
    for (; li < LABELS; li++) this.labels[li].style.opacity = '0';
    // count pills on the nearest venues that hold several events
    let pi = 0;
    for (const c of live) {
      if (pi >= PILLS) break;
      if (c.shown.length < 2) continue;
      const r: Rect = [c.sx + c.sr - 4, c.sy - c.sr - 6, 26, 16];
      if (clash(r, chrome, 2)) continue;
      const b = this.pills[pi++];
      b.dataset.k = c.key;
      b.textContent = c.shown.length > 99 ? '99+' : String(c.shown.length);
      b.title = `${c.shown.length} events at ${c.shown[0].placeName ?? 'this venue'}`;
      b.style.transform = `translate3d(${r[0].toFixed(1)}px, ${r[1].toFixed(1)}px, 0)`;
      b.style.opacity = String(Math.min(1, fade * c.a));
      b.style.pointerEvents = 'auto';
    }
    for (; pi < PILLS; pi++) { const b = this.pills[pi]; b.style.opacity = '0'; b.style.pointerEvents = 'none'; }
  }

  /** The venue under a screen point (host coordinates), nearest first. */
  pick(x: number, y: number): CityCluster | null {
    if (!this.on || !this.group.visible) return null;
    let best: CityCluster | null = null, bd = Infinity;
    for (const c of this.clusters) {
      if (!c.onScreen || c.a < 0.5) continue;
      const d = Math.hypot(c.sx - x, c.sy - y);
      if (d < c.sr + 7 && c.depth < bd) { best = c; bd = c.depth; }
    }
    return best;
  }

  clusterOf(eventId: string): CityCluster | null {
    for (const c of this.clusters) if (c.events.some((e) => e.id === eventId)) return c;
    return null;
  }

  get count() { return this.visible; }

  dispose() {
    this.group.removeFromParent();
    this.beads.dispose();
    this.stalks.dispose();
    this.shadows.dispose();
    for (const l of this.labels) l.remove();
    for (const p of this.pills) p.remove();
  }
}

function fmtDay(iso: string) {
  return new Date(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
}
