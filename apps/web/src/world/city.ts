/**
 * The city layer: every Toronto tech event, lighter than your own rooms. Each venue lays a soft glow
 * on the ground, so busy streets read as a warm density rather than a pile of markers. On top of the
 * glow, venues are gathered by screen distance (no two badges touch) and at most BADGES of the
 * busiest gatherings stand as a small bead with a count. Venues outside the visible city fold into at
 * most four quiet chips at the edge of the frame ("Waterloo · 34"). Labels are few: the hovered bead,
 * and up to three of the nearest when nothing else is close; they always give way to room labels,
 * panels and each other.
 *
 * GPU: three instanced meshes (glow, stalk, bead) whatever the count. DOM: small fixed pools.
 */
import * as THREE from 'three/webgpu';
import { smoothstep, uniform, uv } from 'three/tsl';
import type { CityEvent } from '@/state/city';
import { dry, inGta, placeLatLng, type Spot } from './layout';
import { distanceM, toLocal, type LatLng } from './projection';

export interface CityCluster {
  key: string;
  ll: LatLng;
  spot: Spot;
  /** eased ground position */
  px: number; pz: number;
  /** true distance from the user, metres */
  dist: number;
  /** outside the Greater Toronto Area: in the city view an edge chip, not a bead */
  out: boolean;
  /** true bearing from the user: atan2(z, x) on the ground */
  bearing: number;
  events: CityEvent[];
  /** the events standing at the current time cursor, nearest in time first */
  shown: CityEvent[];
  upcoming: boolean;
  mine: boolean;
  /** screen cache */
  sx: number; sy: number; sr: number; depth: number; onScreen: boolean;
  /** this venue stands for its gathering (bead and badge), and how many events the gathering holds */
  rep: boolean; gn: number; gv: number;
  /** 0..1, eased toward 1 when shown */
  a: number; ta: number;
}

/** px on screen */
/** camera height (m) above which the edge chips show: the whole-GTA frame, not a zoomed-in district */
const EDGE_CHIPS_ABOVE = 60000;
const BEAD_PX = (n: number) => 5 + Math.min(6, Math.sqrt(n) * 1.1);
const LIFT_PX = 16;
const GLOW_PX = (n: number) => 30 + Math.min(34, Math.sqrt(n) * 6);
/** venues closer than this on screen gather under one badge */
const GATHER_PX = 46;
const BADGES = 20;
const MAX = 2048;
const LABELS = 4;
const CHIPS = 4;
type Rect = [number, number, number, number];

/** Towns round Toronto, for naming the edge chips. */
const TOWNS: [string, number, number][] = [
  ['Hamilton', 43.2557, -79.8711], ['Burlington', 43.3255, -79.799], ['Oakville', 43.4675, -79.6877], ['Milton', 43.5183, -79.8774],
  ['Brampton', 43.7315, -79.7624], ['Mississauga', 43.589, -79.6441], ['Vaughan', 43.8361, -79.4983], ['Markham', 43.8561, -79.337],
  ['Richmond Hill', 43.8828, -79.4403], ['Newmarket', 44.0592, -79.4613], ['Pickering', 43.8384, -79.0868], ['Oshawa', 43.8971, -78.8658],
  ['Waterloo', 43.4643, -80.5204], ['Kitchener', 43.4516, -80.4925], ['Guelph', 43.5448, -80.2482], ['Cambridge', 43.3616, -80.3144],
  ['St. Catharines', 43.1594, -79.2469], ['Niagara Falls', 43.0896, -79.0849], ['Barrie', 44.3894, -79.6903], ['Peterborough', 44.3091, -78.3197],
  ['London', 42.9849, -81.2453], ['Kingston', 44.2312, -76.486], ['Ottawa', 45.4215, -75.6972], ['Montréal', 45.5017, -73.5673],
];
const COMPASS = ['East', 'South-east', 'South', 'South-west', 'West', 'North-west', 'North', 'North-east'];
function townNear(ll: LatLng): string | null {
  let best: string | null = null, bd = 45000;
  for (const [n, lat, lng] of TOWNS) { const d = distanceM(ll, { lat, lng }); if (d < bd) { bd = d; best = n; } }
  return best;
}

export class CityLayer {
  readonly group = new THREE.Group();
  private beads: THREE.InstancedMesh;
  private stalks: THREE.InstancedMesh;
  private glows: THREE.InstancedMesh;
  private fade = uniform(0);
  private clusters: CityCluster[] = [];
  private byKey = new Map<string, CityCluster>();
  private labels: HTMLDivElement[] = [];
  private pills: HTMLButtonElement[] = [];
  private chips: HTMLButtonElement[] = [];
  private chipEvents: (CityEvent | null)[] = [];
  private on = false;
  private visible = 0;
  private origin: LatLng = { lat: 0, lng: 0 };
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private c = new THREE.Color();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();
  hovered: string | null = null;
  private pressedKey: string | null = null;
  private pressedAt = 0;
  /** feedback for a press on a bead, its badge or its label */
  press(key: string) { this.pressedKey = key; this.pressedAt = performance.now(); }
  /** the city view: chips at the edge, beads by screen gathering */
  wide = false;
  /** the home map: the city's beads stand back (your own events are the rooms); all of them when the city panel is open */
  onlyMine = false;
  onOpen: (e: CityEvent) => void = () => {};
  onHover: (key: string | null) => void = (k) => { this.hovered = k; };

  constructor(scene: THREE.Scene, private host: HTMLElement) {
    const beadM = new THREE.MeshLambertNodeMaterial({ transparent: true, depthWrite: false });
    beadM.opacityNode = this.fade.mul(0.95);
    beadM.emissive = new THREE.Color('#5a5650');
    this.beads = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 12), beadM, MAX);
    const stalkM = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    stalkM.opacityNode = this.fade.mul(0.5);
    this.stalks = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 6, 1, true).translate(0, 0.5, 0), stalkM, MAX);
    // a flat, crisp-edged tint on the ground under every venue (no soft glow); where venues crowd, they add up
    const glowM = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false }); // a ground decal: from the city view's height 0.4 above the ground is lost in the depth buffer
    // by uv, not positionLocal: on an instanced mesh positionLocal already carries the instance's scale
    const rr = uv().sub(0.5).length().mul(2);
    glowM.opacityNode = smoothstep(1, 0.96, rr).mul(0.14).mul(this.fade);
    this.glows = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 32).rotateX(-Math.PI / 2), glowM, MAX);
    for (const im of [this.glows, this.stalks, this.beads]) {
      im.count = 0;
      im.frustumCulled = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.setColorAt(0, this.c.set('#ffffff'));
    }
    this.glows.renderOrder = 1;
    this.stalks.renderOrder = this.beads.renderOrder = 2;
    this.group.add(this.glows, this.stalks, this.beads);
    this.group.visible = false;
    scene.add(this.group);
    for (let i = 0; i < LABELS; i++) {
      const d = document.createElement('div');
      d.className = 'cl';
      d.setAttribute('role', 'button');
      d.append(document.createElement('b'), document.createElement('small'));
      // a label opens its event like its bead does, and keeps the hover while the pointer is on it
      d.addEventListener('pointerdown', (e) => { e.stopPropagation(); d.classList.add('pressed'); });
      d.addEventListener('click', () => { d.classList.remove('pressed'); const c = d.dataset.k ? this.byKey.get(d.dataset.k) : null; if (c?.shown[0]) { this.press(c.key); this.onOpen(c.shown[0]); } });
      d.addEventListener('pointerenter', () => { if (d.dataset.k) this.onHover(d.dataset.k); });
      d.addEventListener('pointerleave', () => { d.classList.remove('pressed'); if (this.hovered === d.dataset.k) this.onHover(null); });
      host.appendChild(d);
      this.labels.push(d);
    }
    const stop = (b: HTMLElement) => b.addEventListener('pointerdown', (e) => e.stopPropagation());
    for (let i = 0; i < BADGES; i++) {
      const b = document.createElement('button');
      b.className = 'cl-n';
      b.tabIndex = -1;
      stop(b);
      b.addEventListener('click', () => { const k = b.dataset.k; const c = k ? this.byKey.get(k) : null; if (c?.shown[0]) { this.press(c.key); this.onOpen(c.shown[0]); } });
      b.addEventListener('pointerenter', () => this.onHover(b.dataset.k ?? null));
      b.addEventListener('pointerleave', () => { if (this.hovered === b.dataset.k) this.onHover(null); });
      host.appendChild(b);
      this.pills.push(b);
    }
    for (let i = 0; i < CHIPS; i++) {
      const b = document.createElement('button');
      b.className = 'cl-edge';
      b.tabIndex = -1;
      stop(b);
      b.addEventListener('click', () => { const e = this.chipEvents[i]; if (e) this.onOpen(e); });
      host.appendChild(b);
      this.chips.push(b);
      this.chipEvents.push(null);
    }
  }

  /** Group events by venue, mapped exactly as rooms are (so a city bead and a room coincide). */
  setEvents(events: CityEvent[], origin: LatLng, wet: (x: number, z: number) => boolean, skipUrls: Set<string>) {
    const old = this.byKey;
    this.origin = origin;
    this.byKey = new Map();
    for (const e of events) {
      if (e.lat == null || e.lng == null || skipUrls.has(e.url)) continue;
      const key = `${e.lat.toFixed(4)},${e.lng.toFixed(4)}`;
      let c = this.byKey.get(key);
      if (!c) {
        const prev = old.get(key);
        const ll = { lat: e.lat, lng: e.lng };
        const spot = dry(placeLatLng(origin, ll), wet);
        const l = toLocal(origin, ll);
        c = {
          key, ll, spot, px: prev?.px ?? spot.x, pz: prev?.pz ?? spot.z, dist: Math.hypot(l.x, l.z), out: !inGta(ll), bearing: Math.atan2(l.z, l.x),
          events: [], shown: [], upcoming: false, mine: false, sx: 0, sy: 0, sr: 0, depth: 0, onScreen: false,
          rep: prev?.rep ?? false, gn: prev?.gn ?? 0, gv: prev?.gv ?? 0, a: prev?.a ?? 0, ta: 0,
        };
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

  /** Points the city view should hold in frame: every venue inside the visible city. */
  framePoints(): THREE.Vector3[] {
    const out: THREE.Vector3[] = [];
    for (const c of this.clusters) if (c.shown.length && (!this.wide || !c.out)) out.push(new THREE.Vector3(c.spot.x, 0, c.spot.z));
    return out;
  }

  /** `pxPerUnit(depth)`: screen pixels per world unit at that camera distance. */
  tick(dt: number, camPos: THREE.Vector3, pxPerUnit: (depth: number) => number) {
    const f = this.fade.value as number;
    const to = this.on ? 1 : 0;
    this.fade.value = f + (to - f) * Math.min(1, dt * 5);
    if (!this.on && (this.fade.value as number) < 0.01) { this.group.visible = false; this.hideDom(); return; }
    let n = 0, b = 0;
    const ease = Math.min(1, dt * 4);
    for (const c of this.clusters) {
      // on the home map your own events already stand as rooms (pillars with names): the city's
      // count beads would only repeat them, so they wait for the city panel
      c.ta = c.shown.length && !this.onlyMine ? 1 : 0;
      c.a += (c.ta - c.a) * Math.min(1, dt * 6);
      c.px += (c.spot.x - c.px) * ease; c.pz += (c.spot.z - c.pz) * ease;
      if (c.a < 0.02 || (this.wide && c.out)) continue;
      const k = c.shown.length;
      const u = 1 / pxPerUnit(camPos.distanceTo(this.v.set(c.px, 0, c.pz)));
      // from the whole-GTA height the glows grow a little, so where things happen reads at a glance
      const g = GLOW_PX(k) * u * c.a * (1 + 0.6 * Math.min(1, Math.max(0, (camPos.y - 40000) / 120000)));
      this.m.compose(this.v.set(c.px, 0.4, c.pz), this.q, this.s.set(g, 1, g));
      this.glows.setMatrixAt(n, this.m);
      // yours: the accent, as your rooms are; upcoming: a warm glow; past: a quieter grey
      this.glows.setColorAt(n, this.c.set(c.mine ? '#d4552a' : c.upcoming ? '#e3804f' : '#d2b39c'));
      n++;
      if (!c.rep) continue;
      // a press dips the bead for a beat: the click landed
      const pressed = this.pressedKey === c.key ? Math.max(0, 1 - (performance.now() - this.pressedAt) / 220) : 0;
      const hov = (this.hovered === c.key ? 1.25 : 1) * (1 - 0.3 * Math.sin(pressed * Math.PI));
      const r = BEAD_PX(c.gn) * u * c.a * hov, lift = LIFT_PX * u * c.a;
      this.m.compose(this.v.set(c.px, lift, c.pz), this.q, this.s.set(r, r, r));
      this.beads.setMatrixAt(b, this.m);
      this.m.compose(this.v.set(c.px, 0, c.pz), this.q, this.s.set(Math.max(0.6, 0.7 * u), lift, Math.max(0.6, 0.7 * u)));
      this.stalks.setMatrixAt(b, this.m);
      this.c.set(c.mine ? '#d4552a' : c.upcoming ? '#ffffff' : '#c4beb5');
      this.beads.setColorAt(b, this.c);
      this.stalks.setColorAt(b, this.c);
      b++;
    }
    this.visible = n;
    // no ground haze: the map stays white, the accent is for doors and ties
    this.glows.count = 0;
    this.beads.count = this.stalks.count = b;
    for (const im of [this.glows, this.stalks, this.beads]) {
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
  }

  private hideDom() {
    for (const l of this.labels) { l.style.opacity = '0'; l.style.pointerEvents = 'none'; }
    for (const p of [...this.pills, ...this.chips]) { p.style.opacity = '0'; p.style.pointerEvents = 'none'; }
  }

  /**
   * Screen positions, the gathering, the badges, the edge chips and the few labels. `placed` holds
   * the rects room labels already took; `chrome` the panels. City DOM never covers either.
   */
  draw(project: (v: THREE.Vector3) => { x: number; y: number; ok: boolean }, pxPerUnit: (depth: number) => number, chrome: Rect[], placed: Rect[], camPos: THREE.Vector3, top: number) {
    const fade = this.fade.value as number;
    if (!this.group.visible || fade < 0.05) { this.taken = []; this.hideDom(); return; }
    const W = innerWidth, H = innerHeight;
    const clash = (r: Rect, set: Rect[], pad: number) => set.some((p) => r[0] < p[0] + p[2] + pad && p[0] < r[0] + r[2] + pad && r[1] < p[1] + p[3] + pad && p[1] < r[1] + r[3] + pad);
    const live: CityCluster[] = [];
    for (const c of this.clusters) {
      c.onScreen = false;
      c.rep = false;
      if (c.a < 0.3 || !c.shown.length || (this.wide && c.out)) continue;
      const depth = camPos.distanceTo(this.v.set(c.px, 0, c.pz));
      const u = pxPerUnit(depth);
      const p = project(this.v.set(c.px, LIFT_PX / u, c.pz));
      c.sx = p.x; c.sy = p.y; c.depth = depth;
      c.onScreen = p.ok && p.x > -20 && p.x < W + 20 && p.y > top - 20 && p.y < H + 20;
      if (c.onScreen) live.push(c);
    }
    // gather by screen distance: the busiest venue stands for everything within GATHER_PX of it
    live.sort((a, b) => b.shown.length - a.shown.length || (a.key < b.key ? -1 : 1));
    const reps: CityCluster[] = [];
    for (const c of live) {
      let host: CityCluster | null = null;
      for (const r of reps) if (Math.abs(r.sx - c.sx) < GATHER_PX && Math.abs(r.sy - c.sy) < GATHER_PX && Math.hypot(r.sx - c.sx, r.sy - c.sy) < GATHER_PX) { host = r; break; }
      if (host) { host.gn += c.shown.length; host.gv++; host.upcoming ||= c.upcoming; continue; }
      c.gn = c.shown.length; c.gv = 1;
      reps.push(c);
    }
    reps.sort((a, b) => b.gn - a.gn || (a.key < b.key ? -1 : 1));
    const shown = reps.slice(0, BADGES);
    // the hovered gathering keeps its bead even when it would fall past the cap
    const hov = this.hovered ? reps.find((r) => r.key === this.hovered) : undefined;
    if (hov && !shown.includes(hov)) shown[shown.length - 1] = hov;
    for (const c of shown) { c.rep = true; c.sr = Math.max(14, BEAD_PX(c.gn) + 6); }

    const taken: Rect[] = [];
    // badges: the count of a gathering, up and right of its bead; never over a room label or a panel
    let pi = 0;
    for (const c of shown) {
      const b = this.pills[pi];
      if (c.gn < 2) continue;
      const label = c.gn > 999 ? '999+' : String(c.gn);
      const w = 10 + label.length * 6.2, h = 16;
      const r: Rect = [c.sx + BEAD_PX(c.gn) - 2, c.sy - BEAD_PX(c.gn) - h + 4, w, h];
      if (clash(r, chrome, 4) || clash(r, placed, 2) || r[1] < top) continue;
      taken.push(r);
      b.dataset.k = c.key;
      b.textContent = label;
      b.title = c.gv > 1 ? `${c.gn} events at ${c.gv} venues here` : `${c.gn} events at ${c.shown[0].placeName ?? 'this venue'}`;
      b.style.transform = `translate3d(${r[0].toFixed(1)}px, ${r[1].toFixed(1)}px, 0)`;
      b.style.opacity = String(Math.min(1, fade * c.a));
      b.style.pointerEvents = 'auto';
      b.classList.toggle('past', !c.upcoming);
      pi++;
    }
    for (; pi < BADGES; pi++) { const b = this.pills[pi]; b.style.opacity = '0'; b.style.pointerEvents = 'none'; }

    // edge chips: venues outside the visible city, by direction, the four busiest directions
    let ci = 0;
    // zoomed into a part of the city, the towns past its edge are noise: only from high up
    if (this.wide && camPos.y > EDGE_CHIPS_ABOVE) {
      const dirs = new Map<number, { n: number; best: CityCluster; next: CityEvent | null }>();
      const now = Date.now();
      for (const c of this.clusters) {
        if (!c.out || !c.shown.length || c.a < 0.3) continue;
        const s = ((Math.round(c.bearing / (Math.PI / 4)) % 8) + 8) % 8;
        const d = dirs.get(s) ?? { n: 0, best: c, next: null };
        d.n += c.shown.length;
        if (c.shown.length > d.best.shown.length) d.best = c;
        for (const e of c.shown) {
          const t = Date.parse(e.startsAt);
          const cur = d.next ? Date.parse(d.next.startsAt) : NaN;
          // the next one coming up, else the latest past one
          if (!d.next || (t >= now && (cur < now || t < cur)) || (t < now && cur < now && t > cur)) d.next = e;
        }
        dirs.set(s, d);
      }
      const top4 = [...dirs.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, CHIPS);
      const cx = W / 2, cy = (top + H - 96) / 2;
      for (const [s, d] of top4) {
        const ang = s * (Math.PI / 4);
        // a ground point just past the city's edge along that bearing, then held inside the frame
        const R = Math.hypot(d.best.spot.x, d.best.spot.z) || 1;
        const p = project(this.v.set(Math.cos(ang) * R, 0, Math.sin(ang) * R));
        let dx = p.x - cx, dy = p.y - cy;
        if (!p.ok) { dx = Math.cos(ang); dy = Math.sin(ang); }
        const name = townNear(d.best.ll) ?? COMPASS[s];
        const b = this.chips[ci];
        const text = `${name} · ${d.n}`;
        const w = 30 + text.length * 6.6, h = 26;
        // walk from the centre along the direction to the frame's inner edge
        const mx = 24, mt = top + 12, mb = 104;
        const kx = dx > 0 ? (W - mx - w / 2 - cx) / dx : dx < 0 ? (mx + w / 2 - cx) / dx : Infinity;
        const ky = dy > 0 ? (H - mb - h / 2 - cy) / dy : dy < 0 ? (mt + h / 2 - cy) / dy : Infinity;
        // always on the frame's edge (an unprojectable point gave a unit vector, and k = 1 left the
        // chip a pixel from the middle of the screen)
        const k = Math.min(kx, ky);
        if (!Number.isFinite(k)) continue;
        let x = cx + dx * k - w / 2, y = cy + dy * k - h / 2;
        // stay clear of panels and of the other chips: slide along the edge, else leave it out
        let r: Rect = [x, y, w, h];
        for (let t = 0; t < 12 && (clash(r, chrome, 8) || clash(r, taken, 6)); t++) {
          const step = (t % 2 ? -1 : 1) * Math.ceil((t + 1) / 2) * 30;
          if (Math.abs(dx) * H > Math.abs(dy) * W) y = cy + dy * k - h / 2 + step; else x = cx + dx * k - w / 2 + step;
          r = [x, y, w, h];
        }
        if (clash(r, chrome, 8) || clash(r, taken, 6) || y < top) continue;
        taken.push(r);
        this.chipEvents[ci] = d.next;
        b.textContent = '';
        const arrow = document.createElement('i');
        arrow.style.rotate = `${Math.atan2(dy, dx).toFixed(3)}rad`;
        arrow.textContent = '→';
        b.append(arrow, text);
        b.title = `${d.n} event${d.n === 1 ? '' : 's'} beyond the city, toward ${name}${d.next ? `. Next: ${d.next.name}` : ''}`;
        b.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
        b.style.opacity = String(Math.min(1, fade) * 0.92);
        b.style.pointerEvents = 'auto';
        ci++;
      }
    }
    for (; ci < CHIPS; ci++) { const b = this.chips[ci]; b.style.opacity = '0'; b.style.pointerEvents = 'none'; this.chipEvents[ci] = null; }

    // labels: the hovered bead always (somewhere free), then up to three of the nearest beads, each
    // only where nothing else is close
    let li = 0;
    const order = [...shown].sort((a, b) => (a.key === this.hovered ? -1 : b.key === this.hovered ? 1 : 0) || a.depth - b.depth);
    let near = 0;
    for (const c of order) {
      if (li >= LABELS) break;
      const isHov = c.key === this.hovered;
      if (!isHov && near >= 3) break;
      const e = c.shown[0];
      const l = this.labels[li];
      const w = Math.min(200, 26 + Math.max(e.name.length * 6.1, 90)), h = 34;
      const br = BEAD_PX(c.gn);
      const opts: [number, number][] = isHov
        ? [[c.sx - w / 2, c.sy - br - h - 8], [c.sx - w / 2, c.sy + br + 10], [c.sx + br + 12, c.sy - h / 2], [c.sx - br - 12 - w, c.sy - h / 2]]
        : [[c.sx - w / 2, c.sy - br - h - 8]];
      let r: Rect | null = null;
      for (const [x0, y0] of opts) {
        const x = Math.max(8, Math.min(W - 8 - w, x0));
        const cand: Rect = [x, y0, w, h];
        const pad = isHov ? 4 : 14;
        if (y0 < top || y0 + h > H - 8 || clash(cand, chrome, 8) || clash(cand, placed, pad) || clash(cand, taken, isHov ? 2 : 10)) continue;
        r = cand;
        break;
      }
      // the hovered bead always gets its label: over the rooms' labels if nowhere is free
      if (!r && isHov) for (const [x0, y0] of opts) {
        const x = Math.max(8, Math.min(W - 8 - w, x0));
        const cand: Rect = [x, y0, w, h];
        if (y0 < top || y0 + h > H - 8 || clash(cand, chrome, 8)) continue;
        r = cand;
        break;
      }
      if (!isHov) near++;
      if (!r) continue;
      (l.firstChild as HTMLElement).textContent = e.name;
      const more = c.gn > 1 ? (c.gv > 1 ? ` · ${c.gn} events nearby` : ` · +${c.gn - 1} here`) : '';
      (l.lastChild as HTMLElement).textContent = `${fmtDay(e.startsAt)}${more}`;
      l.style.width = `${w}px`;
      l.style.transform = `translate3d(${r[0].toFixed(1)}px, ${r[1].toFixed(1)}px, 0)`;
      l.style.opacity = String(Math.min(1, fade));
      l.style.pointerEvents = 'auto';
      l.dataset.k = c.key;
      l.classList.toggle('past', !c.upcoming);
      l.classList.toggle('hov', isHov);
      taken.push(r);
      li++;
    }
    for (; li < LABELS; li++) { this.labels[li].style.opacity = '0'; this.labels[li].style.pointerEvents = 'none'; }
    // what the map's own labels must keep clear of next frame: every bead, badge, chip and label
    this.taken = taken;
    for (const c of shown) taken.push([c.sx - c.sr, c.sy - c.sr, c.sr * 2, c.sr * 2]);
  }
  /** Screen rects the city layer drew last frame (beads, badges, chips, labels): road names yield to them. */
  taken: Rect[] = [];

  /** The bead under a screen point (host coordinates): at least a 28 px target, nearest first. */
  pick(x: number, y: number): CityCluster | null {
    if (!this.on || !this.group.visible) return null;
    let best: CityCluster | null = null, bd = Infinity;
    for (const c of this.clusters) {
      if (!c.onScreen || !c.rep || c.a < 0.5) continue;
      const d = Math.hypot(c.sx - x, c.sy - y);
      if (d < c.sr && d < bd) { best = c; bd = d; }
    }
    return best;
  }

  clusterOf(eventId: string): CityCluster | null {
    for (const c of this.clusters) if (c.events.some((e) => e.id === eventId)) return c;
    return null;
  }

  get count() { return this.visible; }
  /** venues inside the visible city that stand at this time cursor (whether on screen or not) */
  get inside() { let n = 0; for (const c of this.clusters) if (c.shown.length && !c.out) n++; return n; }
  /** of those, how many are on screen */
  get onScreenInside() { let n = 0; for (const c of this.clusters) if (c.onScreen && c.shown.length && !c.out) n++; return n; }

  dispose() {
    this.group.removeFromParent();
    this.beads.dispose();
    this.stalks.dispose();
    this.glows.dispose();
    for (const l of this.labels) l.remove();
    for (const p of [...this.pills, ...this.chips]) p.remove();
  }
}

function fmtDay(iso: string) {
  const d = new Date(iso);
  return d.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}
