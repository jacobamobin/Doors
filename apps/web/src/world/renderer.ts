/**
 * The world: city, ground, people, events, places, arcs and particles, driven by the rooms store.
 * Rendered with three.js WebGPURenderer (falls back to WebGL 2 automatically).
 */
import * as THREE from 'three/webgpu';
import { float, mix, positionLocal, smoothstep, uniform, vec3, color, time, sin } from 'three/tsl';
import type { NodeRef } from '@rooms/core';
import { useRooms, rooms, type RoomsState } from '@/state/store';
import { clock } from '@/state/clock';
import { connectionsOf, eventTime, homeEvent, knows, otherEnd, pathBetween, refKey, sameRef } from '@/state/graph';
import { startDrag } from '@/ui/drag';
import { loadArea, groundMask } from './area';
import { buildCity, ripple, cityFade, ACCENT } from './buildings';
import { buildGround, GROUND, scan } from './ground';
import { Atlas } from './atlas';
import { PeopleLayer, type PersonSprite } from './people';
import { Particles } from './particles';
import { Arcs, type ArcSpec } from './arcs';
import { CameraRig } from './camera';
import { eventSpots, ringSlot, placeLatLng, type Spot } from './layout';
import { STAN_HQ, toLatLng, distanceM, type LatLng } from './projection';
import { clearRenderer, setRenderer, startLoop } from './loop';
import { clearWorld, setWorld, type WorldApi } from './instance';
import { NetworkLayout } from './network';

const EXTENT = 1600;
const PERSON_Y = 18;
const PORTRAIT_PX = 30;

interface Marker {
  id: string;
  kind: 'event' | 'place';
  spot: Spot;
  group: THREE.Group;
  alpha: number; ta: number;
  rise: number; vr: number; tr: number;
  /** measured label size, for overlap tests */
  lw?: number; lh?: number;
  height: number;
  label: HTMLDivElement;
  opacity: { value: number };
  sx: number; sy: number; topY: number; onScreen: boolean;
  revealedAt: number;
}

export interface WorldDom {
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  labels: HTMLElement;
  svg: SVGSVGElement;
}

export async function createWorld(dom: WorldDom): Promise<WorldApi> {
  const { host, canvas } = dom;
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(host.clientWidth, host.clientHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.VSMShadowMap; // soft penumbrae; PCFSoft is gone in this three
  renderer.toneMapping = THREE.NoToneMapping;
  await renderer.init();
  const backend = (renderer.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';

  const scene = new THREE.Scene();
  scene.background = GROUND.clone();
  scene.fog = new THREE.Fog(GROUND.clone(), 3200, 9000);

  const rig = new CameraRig(host, host.clientWidth / host.clientHeight);
  const camera = rig.camera;

  const hemi = new THREE.HemisphereLight('#ffffff', '#ebe5dc', 2.6);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fffaf2', 0.9);
  sun.position.set(-900, 1600, 700);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  const sc = sun.shadow.camera as THREE.OrthographicCamera;
  sc.left = -1800; sc.right = 1800; sc.top = 1800; sc.bottom = -1800; sc.near = 100; sc.far = 5000;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.8;
  sun.shadow.radius = 6;
  sun.shadow.blurSamples = 10;
  scene.add(sun, sun.target);

  let ground = buildGround(null, EXTENT);
  scene.add(ground);
  let city: THREE.Mesh | null = null;
  let origin: LatLng = STAN_HQ;
  let areaFor: LatLng | null = null;
  ripple.value = 0;

  async function loadCity(o: LatLng) {
    if (areaFor && distanceM(areaFor, o) < 150) return;
    areaFor = o;
    try {
      const area = await loadArea(o);
      if (areaFor !== o) return;
      const mesh = buildCity(area, EXTENT);
      const g = buildGround(groundMask(area, EXTENT), EXTENT);
      if (city) { scene.remove(city); city.geometry.dispose(); }
      scene.remove(ground);
      city = mesh;
      ground = g;
      scene.add(ground, city);
    } catch (e) {
      console.warn('city unavailable', e);
    }
  }
  loadCity(origin);

  // the user's own ground marker
  const youRing = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 96).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: '#16161a', transparent: true, opacity: 0.35, depthWrite: false }));
  youRing.position.y = 0.6;
  youRing.renderOrder = 2;
  scene.add(youRing);

  const atlas = new Atlas(2048);
  const people = new PeopleLayer(atlas, 2048);
  scene.add(people.shadows, people.sprite);
  const particles = new Particles();
  scene.add(particles.sprite);
  const arcs = new Arcs(dom.svg, host);

  /* ---------- markers ---------- */
  const markers = new Map<string, Marker>();
  const pillarGeo = new THREE.CylinderGeometry(1, 1, 1, 24, 1, true).translate(0, 0.5, 0);
  const capGeo = new THREE.SphereGeometry(1, 24, 16);
  const discGeo = new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2);
  const diamondGeo = new THREE.OctahedronGeometry(1, 0);

  function makeMarker(kind: 'event' | 'place', id: string, spot: Spot, upcoming: boolean, name: string, sub: string): Marker {
    const group = new THREE.Group();
    group.position.set(spot.x, 0, spot.z);
    const opacity = uniform(0);
    if (kind === 'event') {
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
      const y = positionLocal.y;
      m.colorNode = upcoming ? color('#ffffff') : color(ACCENT);
      m.opacityNode = float(1).sub(y).pow(1.35).mul(upcoming ? 0.95 : 0.72).mul(opacity).add(smoothstep(0.985, 1, y).mul(0));
      const beam = new THREE.Mesh(pillarGeo, m);
      beam.scale.set(7, 1, 7);
      beam.renderOrder = 3;
      const capM = new THREE.MeshLambertNodeMaterial({ transparent: true });
      capM.colorNode = upcoming ? color('#ffffff') : color(ACCENT);
      capM.emissiveNode = upcoming ? vec3(0.25, 0.25, 0.25) : vec3(ACCENT.r * 0.45, ACCENT.g * 0.45, ACCENT.b * 0.45);
      capM.opacityNode = opacity;
      const cap = new THREE.Mesh(capGeo, capM);
      cap.scale.setScalar(5.2);
      cap.name = 'cap';
      const dm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
      const pulse = sin(time.mul(2.2)).mul(0.5).add(0.5);
      dm.colorNode = color(ACCENT);
      const r = positionLocal.xz.length();
      dm.opacityNode = smoothstep(1, 0.86, r).mul(mix(float(0.1), float(0.34), smoothstep(0.75, 0.98, r))).mul(opacity).mul(mix(float(0.85), float(1.15), pulse));
      const disc = new THREE.Mesh(discGeo, dm);
      disc.scale.setScalar(44);
      disc.position.y = 0.4;
      disc.renderOrder = 2;
      group.add(beam, cap, disc);
    } else {
      const m = new THREE.MeshLambertNodeMaterial({ transparent: true });
      m.colorNode = color('#34363d');
      m.opacityNode = opacity;
      const d = new THREE.Mesh(diamondGeo, m);
      d.scale.set(7, 10, 7);
      d.position.y = 34;
      d.castShadow = true;
      d.name = 'diamond';
      group.add(d);
    }
    scene.add(group);
    const label = document.createElement('div');
    label.className = `wl wl-${kind}${upcoming ? ' upcoming' : ''}`;
    const b = document.createElement('b');
    b.textContent = name;
    const s = document.createElement('small');
    s.textContent = sub;
    label.append(b, s);
    dom.labels.appendChild(label);
    return { id, kind, spot, group, alpha: 0, ta: 0, rise: 0, vr: 0, tr: 0, height: 80, label, opacity, sx: 0, sy: 0, topY: 0, onScreen: false, revealedAt: clock.now };
  }

  /* ---------- people ---------- */
  const sprites = new Map<string, PersonSprite>();
  const me = (): PersonSprite | null => { const g = rooms().graph; return g ? sprites.get(g.meId) ?? null : null; };
  function spriteFor(id: string, name: string, photo: string | null, x: number, z: number): PersonSprite {
    let p = sprites.get(id);
    if (!p) {
      p = { id, tile: atlas.slot(id, name, photo), x, y: 0, z, vx: 0, vy: 0, vz: 0, tx: x, ty: PERSON_Y, tz: z, s: 0, vs: 0, ts: 1, a: 0, ta: 1, ring: 0, lift: 0, hidden: false, sx: 0, sy: 0, sz: 0, onScreen: false };
      sprites.set(id, p);
    }
    return p;
  }

  /* ---------- network view ---------- */
  const net = new NetworkLayout();
  let netOn = false;
  const NET_Y = PERSON_Y + 10;
  const hullG = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  dom.svg.insertBefore(hullG, dom.svg.firstChild);
  const hulls = new Map<string, { path: SVGPathElement; label: HTMLDivElement }>();
  function enterNetwork() {
    const s = rooms();
    if (!s.graph || !s.index) return;
    const ids = Object.keys(s.graph.people).filter((id) => id !== s.graph!.meId && s.revealed.has(id));
    net.build(s.graph, s.index, ids, spacing, (id) => { const p = sprites.get(id); return p ? { x: p.x, z: p.z } : { x: 0, z: 0 }; });
    for (let i = 0; i < 60; i++) net.tick(); // pre-settle a little so the lift reads as one motion
    let R = 300;
    for (const a of net.anchors.values()) R = Math.max(R, Math.hypot(a.x, a.z) + spacing * 4);
    netOn = true;
    rig.fly({ target: new THREE.Vector3(0, 0, R * 0.1), distance: Math.min(5200, R * 3.3), tilt: 0.4 }, 4);
    for (const g of net.groups) {
      if (hulls.has(g.id)) continue;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', 'hull');
      hullG.appendChild(path);
      const label = document.createElement('div');
      label.className = 'hull-label';
      dom.labels.appendChild(label);
      hulls.set(g.id, { path, label });
    }
    layoutDirty = true;
  }
  function leaveNetwork() {
    netOn = false;
    net.stop();
    for (const h of hulls.values()) { h.path.remove(); h.label.remove(); }
    hulls.clear();
    layoutDirty = true;
    flyHome();
  }
  const hullPts: [number, number][] = [];
  function drawHulls() {
    for (const g of net.groups) {
      const h = hulls.get(g.id);
      if (!h) continue;
      hullPts.length = 0;
      let n = 0;
      for (const id of g.members) {
        const p = sprites.get(id);
        if (!p || !p.onScreen || p.a < 0.3) continue;
        n++;
        const r = PORTRAIT_PX * 0.9;
        for (let k = 0; k < 8; k++) hullPts.push([p.sx + Math.cos((k / 8) * Math.PI * 2) * r, p.sy + Math.sin((k / 8) * Math.PI * 2) * r]);
      }
      if (n < 2) { h.path.setAttribute('d', ''); h.label.style.opacity = '0'; continue; }
      const hull = convexHull(hullPts);
      let d = '';
      for (let i = 0; i < hull.length; i++) {
        const a = hull[i], b = hull[(i + 1) % hull.length];
        const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        d += (i ? ' Q' : 'M' + ((hull[hull.length - 1][0] + a[0]) / 2).toFixed(1) + ' ' + ((hull[hull.length - 1][1] + a[1]) / 2).toFixed(1) + ' Q') + ` ${a[0].toFixed(1)} ${a[1].toFixed(1)} ${m[0].toFixed(1)} ${m[1].toFixed(1)}`;
      }
      h.path.setAttribute('d', d + ' Z');
      const top = hull.reduce((a, b) => (b[1] < a[1] ? b : a));
      const cx = hull.reduce((s, p) => s + p[0], 0) / hull.length;
      h.label.textContent = `${g.label} · ${g.members.length}`;
      h.label.style.opacity = '1';
      h.label.style.transform = `translate3d(${cx.toFixed(1)}px, ${(top[1] - 6).toFixed(1)}px, 0)`;
    }
  }

  /* ---------- layout from the store ---------- */
  let dragging: NodeRef | null = null;
  let layoutDirty = true;
  let lastAgentCount = 0;
  /** Ring spacing in metres, from the current zoom, so portraits never pile up: zooming re-flows clusters. */
  let spacing = 40;
  const wantSpacing = () => {
    const d = rig.current().distance;
    const pxPerM = H / (2 * d * Math.tan((camera.fov * Math.PI) / 360));
    return Math.max(9, Math.min(120, (PORTRAIT_PX * 1.12) / pxPerM));
  };

  function fmtDate(iso: string | null) {
    if (!iso) return '';
    return new Date(iso).toLocaleDateString('en-CA', { month: 'short', year: 'numeric' });
  }

  function posOf(n: NodeRef): THREE.Vector3 | null {
    if (n.kind === 'person') { const p = sprites.get(n.id); return p && p.s > 0.05 ? new THREE.Vector3(p.x, p.y, p.z) : null; }
    const m = markers.get(n.id);
    if (!m) return null;
    return new THREE.Vector3(m.spot.x, m.kind === 'event' ? Math.max(8, m.height * m.rise * 0.55) : 34, m.spot.z);
  }

  function relayout() {
    layoutDirty = false;
    const s = rooms();
    const g = s.graph, ix = s.index;
    if (!g || !ix) return;
    const now = clock.now;
    const cursor = s.timeCursor ?? Infinity;
    const known = knows(g, ix);
    const spots = eventSpots(origin, g);

    // selection context
    const focus = new Set<string>();
    let sel: NodeRef | null = s.selected;
    if (sel) {
      focus.add(sel.id);
      for (const e of connectionsOf(g, sel)) focus.add(otherEnd(e, sel).id);
    }
    const hl = s.highlight;
    if (hl) for (const n of hl.nodes) focus.add(n.id);
    const dimming = !!sel || !!hl;

    // events and places
    const upcomingCut = Date.now();
    for (const e of Object.values(g.events)) {
      const spot = spots.get(e.id);
      if (!spot || !s.revealed.has(e.id)) continue;
      let m = markers.get(e.id);
      const t = eventTime(g, e.id);
      if (!m) {
        const sub = [fmtDate(e.startsAt), spot.far ? `${Math.round(spot.far / 1000)} km away` : null].filter(Boolean).join(' · ');
        m = makeMarker('event', e.id, spot, t > upcomingCut, e.name, sub);
        m.revealedAt = s.revealed.get(e.id) ?? now;
        markers.set(e.id, m);
      }
      const n = ix.attendees.get(e.id)?.size ?? 0;
      m.height = 110 + Math.min(220, n * 10);
      m.tr = 1;
      const after = Number.isFinite(t) && t > cursor;
      m.ta = after ? 0.12 : dimming && !focus.has(e.id) ? 0.22 : 1;
    }
    for (const p of Object.values(g.places)) {
      if (!s.revealed.has(p.id) || !isVenue(p.kind)) continue;
      let m = markers.get(p.id);
      if (!m) {
        m = makeMarker('place', p.id, placeLatLng(origin, p), false, p.name, p.kind);
        markers.set(p.id, m);
      }
      m.tr = 1;
      m.ta = dimming && !focus.has(p.id) ? 0.22 : 1;
    }

    // people stand round the event they most recently shared with me (as of the time cursor)
    const groups = new Map<string, string[]>();
    const loose: string[] = [];
    for (const id of Object.keys(g.people)) {
      if (id === g.meId || !s.revealed.has(id)) continue;
      const home = homeEvent(g, ix, id, cursor);
      if (home && spots.has(home) && markers.has(home)) (groups.get(home) ?? groups.set(home, []).get(home)!).push(id);
      else loose.push(id);
    }
    const order = (a: string, b: string) => Number(known.has(b)) - Number(known.has(a)) || a.localeCompare(b);
    const place = (id: string, x: number, z: number, from: { x: number; z: number }) => {
      const P = g.people[id];
      const p = spriteFor(id, P.name, P.photoUrl, from.x, from.z);
      p.tx = x; p.tz = z; p.ty = PERSON_Y;
      p.ts = 1;
      const firstT = Math.min(...[...(ix.attended.get(id) ?? [])].map((e) => eventTime(g, e)).filter(Number.isFinite), Infinity);
      const before = !Number.isFinite(cursor) || firstT <= cursor;
      p.ta = !before ? 0.1 : dimming && !focus.has(id) ? 0.22 : 1;
      p.ring = (sel && sel.kind === 'person' && sel.id === id) || hl?.nodes.some((n) => n.id === id) ? 2 : known.has(id) ? 1 : 0;
    };
    for (const [ev, ids] of groups) {
      ids.sort(order);
      const sp = spots.get(ev)!;
      const phase = (ev.length * 1.7) % Math.PI;
      ids.forEach((id, k) => {
        const [dx, dz] = ringSlot(k, spacing, phase);
        place(id, sp.x + dx, sp.z + dz, sp);
      });
    }
    loose.sort(order);
    loose.forEach((id, k) => {
      const [dx, dz] = ringSlot(k + 6, spacing, 0.3);
      place(id, dx, dz, { x: 0, z: 0 });
    });
    if (netOn) {
      const q = s.filter.trim().toLowerCase();
      for (const id of Object.keys(g.people)) {
        const p = sprites.get(id);
        if (!p || id === g.meId) continue;
        const P = g.people[id];
        const match = !q || `${P.name} ${P.headline ?? ''} ${P.publicRole ?? ''}`.toLowerCase().includes(q);
        p.ty = NET_Y;
        p.ta = !match ? 0.15 : dimming && !focus.has(id) ? 0.22 : 1;
        if (net.bridges.has(id) && p.ring < 2) p.ring = 2;
      }
      for (const m of markers.values()) m.ta = Math.min(m.ta, 0.12);
    }
    // me
    const M = g.people[g.meId];
    if (M) {
      const p = spriteFor(M.id, M.name, M.photoUrl, 0, 0);
      p.tx = 0; p.tz = 0; p.ty = PERSON_Y + 6; p.ts = 1; p.ring = 3;
      p.ta = dimming && !focus.has(M.id) ? 0.5 : 1;
    }
    // people that left the graph (hidden) fade away
    for (const [id, p] of sprites) if (!g.people[id]) { p.ta = 0; p.ts = 0; }

    // arcs
    const specs: ArcSpec[] = [];
    if (sel) {
      for (const e of connectionsOf(g, sel)) {
        const o = otherEnd(e, sel);
        specs.push({
          key: `${refKey(sel)}>${refKey(o)}:${e.kind}`,
          from: () => posOf(sel!), to: () => posOf(o),
          strength: e.kind === 'teammate' || e.kind === 'works_at' || e.kind === 'role_at' ? 'strong' : 'weak',
          evidence: e.evidence, sourceUrl: e.sourceUrl,
        });
      }
    }
    if (hl) {
      hl.edges.forEach((e) => specs.push({ key: `hl:${refKey(e.src)}>${refKey(e.dst)}:${e.confirmed ? 'c' : e.kind === 'role_at' ? 'd' : 'p'}`, from: () => posOf(e.src), to: () => posOf(e.dst), strength: e.confirmed ? 'confirmed' : e.kind === 'role_at' ? 'dashed' : 'path', evidence: e.evidence, sourceUrl: e.sourceUrl }));
    }
    // while the world builds, links draw themselves in as they are found: me to each room I was in,
    // and me to each person I built something with
    // the network view shows who built with whom
    if (netOn && !sel && !hl) {
      const seen = new Set<string>();
      for (const e of g.edges) {
        if (specs.length >= 180) break;
        if (e.kind !== 'teammate' || e.src.id === g.meId || e.dst.id === g.meId || !s.revealed.has(e.src.id) || !s.revealed.has(e.dst.id)) continue;
        const k = e.src.id < e.dst.id ? e.src.id + e.dst.id : e.dst.id + e.src.id;
        if (seen.has(k)) continue;
        seen.add(k);
        specs.push({ key: `n:${k}`, from: () => posOf(e.src), to: () => posOf(e.dst), strength: 'net', evidence: e.evidence, sourceUrl: e.sourceUrl });
      }
    }
    if (s.phase === 'building' && !sel && !hl) {
      const me: NodeRef = { kind: 'person', id: g.meId };
      for (const e of g.edges) {
        if (specs.length >= 48) break;
        const mine = e.src.id === g.meId ? e.dst : e.dst.id === g.meId ? e.src : null;
        if (!mine || !s.revealed.has(mine.id) || !(e.kind === 'attended' || e.kind === 'teammate')) continue;
        specs.push({ key: `b:${refKey(mine)}`, from: () => posOf(me), to: () => posOf(mine), strength: e.kind === 'teammate' ? 'strong' : 'weak', evidence: e.evidence, sourceUrl: e.sourceUrl });
      }
    }
    arcs.set(specs, now);
  }

  /* ---------- store wiring ---------- */
  const unsub = useRooms.subscribe((s: RoomsState, prev: RoomsState) => {
    if (s.graph !== prev.graph || s.revealVersion !== prev.revealVersion || s.selected !== prev.selected || s.timeCursor !== prev.timeCursor || s.highlight !== prev.highlight) layoutDirty = true;
    if (s.origin && s.origin !== prev.origin) {
      origin = s.origin;
      if (distanceM(origin, areaFor ?? STAN_HQ) > 150) loadCity(origin);
    }
    if (s.phase !== prev.phase) onPhase(s.phase, prev.phase);
    if (s.view !== prev.view) (s.view === 'network' ? enterNetwork() : leaveNetwork());
    if (s.filter !== prev.filter) layoutDirty = true;
    if (netOn && s.revealVersion !== prev.revealVersion) enterNetwork();
    if (s.agentEvents.length !== lastAgentCount) {
      const fresh = s.agentEvents.slice(lastAgentCount);
      lastAgentCount = s.agentEvents.length;
      for (const e of fresh) sparkFor(e.url ?? e.message);
    }
    if (s.hovered !== prev.hovered) hoverTag(s.hovered);
    // while the world builds, keep every marker that has risen in frame
    if (s.phase === 'building' && s.revealVersion !== prev.revealVersion) {
      let n = 0;
      for (const m of markers.values()) if (m.tr > 0) n++;
      if (n !== framedMarkers && !rig.flying && clock.now - lastFrameAt > 2.5) { framedMarkers = n; lastFrameAt = clock.now; flyHome(); }
    }
  });
  let framedMarkers = 0;
  let lastFrameAt = -10;

  let rippleStart: number | null = null;
  function onPhase(phase: RoomsState['phase'], prev: RoomsState['phase']) {
    if (phase === 'candidates' && prev === 'enter') {
      rippleStart = clock.now;
      rig.fly({ target: new THREE.Vector3(0, 0, 0), distance: 2300, tilt: 0.78, heading: 0.35 }, 2.2);
    }
    if (phase === 'building') rig.fly({ target: new THREE.Vector3(0, 0, -60), distance: 1900, tilt: 0.86, heading: 0.3 }, 2.5);
    if (phase === 'ready') flyHome();
  }

  /**
   * Fly so the points fill the screen between the side panels (`leftPx`/`rightPx` of chrome), with
   * room for the top bar and the ask bar.
   */
  function frameXZ(pts: [number, number][], leftPx: number, rightPx: number, o: { heading?: number; tilt?: number; k?: number; minR?: number } = {}) {
    let cx = 0, cz = 0;
    for (const [x, z] of pts) { cx += x; cz += z; }
    cx /= pts.length; cz /= pts.length;
    let r = o.minR ?? 120;
    for (const [x, z] of pts) r = Math.max(r, Math.hypot(x - cx, z - cz));
    const cur = rig.current();
    const heading = o.heading ?? cur.heading;
    const tilt = o.tilt ?? Math.min(cur.tilt, 0.8);
    const usableW = Math.max(0.35, (W - leftPx - rightPx - 60) / W);
    const usableH = Math.max(0.5, (H - 190) / H);
    const distance = Math.min(4200, Math.max(520, (r * 2.5) / Math.min(usableW * (W / H), usableH)));
    const pxPerM = H / (2 * distance * Math.tan((camera.fov * Math.PI) / 360));
    const off = (rightPx - leftPx) / 2 / pxPerM;
    // the ask bar is taller than the top bar: nudge the subject up the screen (south of the target)
    const up = 30 / pxPerM;
    rig.fly({ target: new THREE.Vector3(cx + Math.cos(heading) * off + Math.sin(heading) * up, 0, cz - Math.sin(heading) * off + Math.cos(heading) * up), distance, tilt, heading }, o.k ?? 3.2);
  }

  /** Frame everything on the map: me and every marker that has risen, clear of the panels. */
  function flyHome() {
    const pts: [number, number][] = [[0, 0]];
    for (const m of markers.values()) if (m.tr > 0) pts.push([m.spot.x, m.spot.z]);
    // and the crowds standing round them
    for (const p of sprites.values()) if (p.ta > 0.5) pts.push([p.tx, p.tz]);
    const building = rooms().phase === 'building';
    frameXZ(pts, building ? 330 : 0, building ? 350 : 0, { heading: 0.22, tilt: 0.86, minR: 300 });
  }

  // a spark per page read, from me towards the thing it found (or a random bearing)
  let sparkSeed = 1;
  function sparkFor(key: string) {
    let h = sparkSeed++;
    for (const ch of key) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
    const a = (h % 3600) / 3600 * Math.PI * 2;
    const r = 700 + (h % 900);
    const from = new THREE.Vector3(0, PERSON_Y + 6, 0);
    particles.emit(from, new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r), clock.now, 1.5 + (h % 10) / 10);
    // a second, smaller echo makes a busy swarm read as busy
    particles.emit(from, new THREE.Vector3(Math.cos(a + 0.4) * r * 0.6, 0, Math.sin(a + 0.4) * r * 0.6), clock.now + 0.15, 1.3);
  }

  /* ---------- hover tag (the one DOM portrait on the map) ---------- */
  const tag = document.createElement('div');
  tag.className = 'ptag';
  dom.labels.appendChild(tag);
  let tagFor: string | null = null;
  function hoverTag(n: NodeRef | null) {
    const g = rooms().graph;
    if (!n || n.kind !== 'person' || !g?.people[n.id]) { tag.classList.remove('on'); tagFor = null; return; }
    const p = g.people[n.id];
    tagFor = n.id;
    const ix = rooms().index!;
    const shared = ix.attended.get(n.id);
    const mine = ix.attended.get(g.meId);
    const both = shared && mine ? [...shared].filter((e) => mine.has(e)).length : 0;
    tag.innerHTML = '';
    const b = document.createElement('b');
    b.textContent = n.id === g.meId ? 'You' : p.name;
    const s = document.createElement('small');
    s.textContent = n.id === g.meId ? p.name : both ? `${both} room${both === 1 ? '' : 's'} together${p.headline ? ' · ' + p.headline : ''}` : p.publicRole ?? p.headline ?? 'Via your network';
    tag.append(b, s);
    tag.classList.add('on');
  }

  /* ---------- picking ---------- */
  const v3 = new THREE.Vector3();
  let W = host.clientWidth, H = host.clientHeight;
  function project(v: THREE.Vector3) {
    v3.copy(v).project(camera);
    return { x: (v3.x * 0.5 + 0.5) * W, y: (-v3.y * 0.5 + 0.5) * H, ok: v3.z < 1 && v3.z > -1 };
  }
  function pick(x: number, y: number): NodeRef | null {
    const r = host.getBoundingClientRect();
    x -= r.left; y -= r.top;
    let best: PersonSprite | null = null, bd = Infinity;
    for (const p of sprites.values()) {
      if (!p.onScreen || p.a < 0.15 || p.s < 0.3) continue;
      const rad = (PORTRAIT_PX * p.s * (p.ring === 3 ? 1.3 : 1)) / 2 + 3;
      const d = Math.hypot(p.sx - x, p.sy - y);
      if (d < rad && (p.sz < bd)) { best = p; bd = p.sz; }
    }
    if (best) return { kind: 'person', id: best.id };
    let bm: Marker | null = null, bmd = Infinity;
    for (const m of markers.values()) {
      if (!m.onScreen || m.alpha < 0.15) continue;
      let d: number;
      if (m.kind === 'place') d = Math.hypot(m.sx - x, m.topY - y);
      else {
        // distance to the pillar's screen segment
        const ax = m.sx, ay = m.sy, by = m.topY;
        const t = Math.max(0, Math.min(1, (y - ay) / ((by - ay) || 1)));
        d = Math.hypot(x - ax, y - (ay + (by - ay) * t));
      }
      if (d < 12 && d < bmd) { bm = m; bmd = d; }
    }
    return bm ? { kind: bm.kind, id: bm.id } : null;
  }

  /* ---------- pointer ---------- */
  let down: { x: number; y: number; hit: NodeRef | null; id: number } | null = null;
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const hit = pick(e.clientX, e.clientY);
    down = { x: e.clientX, y: e.clientY, hit, id: e.pointerId };
    if (hit) {
      e.stopPropagation(); // the map controls never see a grab
      e.preventDefault();
    }
  };
  const onMove = (e: PointerEvent) => {
    if (down?.hit && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) {
      const hit = down.hit;
      const o = posOf(hit);
      const r = host.getBoundingClientRect();
      const sp = o ? project(o) : null;
      down = null;
      startDrag(hit, e, sp ? { x: sp.x + r.left, y: sp.y + r.top } : undefined);
      return;
    }
    if (e.buttons) return;
    const hit = pick(e.clientX, e.clientY);
    host.style.cursor = hit ? 'grab' : '';
    rooms().hover(hit);
  };
  const onUp = (e: PointerEvent) => {
    if (!down || e.pointerId !== down.id) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    const hit = down.hit;
    down = null;
    if (moved > 4) return;
    const s = rooms();
    if (s.phase === 'enter' || s.phase === 'candidates') return;
    if (hit) {
      s.select(sameRef(hit, s.selected) ? null : hit);
      if (hit.kind !== 'person' && !sameRef(hit, s.selected)) api.flyTo(hit);
    } else if (s.selected || s.highlight) {
      s.select(null);
    }
  };
  host.addEventListener('pointerdown', onDown, { capture: true });
  host.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  const onLeave = () => rooms().hover(null);
  host.addEventListener('pointerleave', onLeave);

  // drag a person onto a person: show the path between them
  const onPath = (e: Event) => {
    const { a, b } = (e as CustomEvent<{ a: NodeRef; b: NodeRef }>).detail;
    const s = rooms();
    if (!s.graph || !s.index) return;
    const steps = pathBetween(s.graph, s.index, a.id, b.id, 4);
    if (!steps) return;
    const nodes: NodeRef[] = [a, ...steps.map((st) => ({ kind: 'person' as const, id: st.personId }))];
    const edges = steps.map((st, i) => ({ id: 'path' + i, src: nodes[i], dst: nodes[i + 1], kind: 'teammate' as const, evidence: st.evidence, sourceUrl: st.sourceUrl, confidence: 1, confirmed: false }));
    s.select(null);
    s.setHighlight({ nodes, edges });
  };
  window.addEventListener('rooms:path', onPath);

  /* ---------- resize ---------- */
  const ro = new ResizeObserver(() => {
    W = host.clientWidth; H = host.clientHeight;
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
  });
  ro.observe(host);

  /* ---------- per-frame simulation ---------- */
  const spring = (x: number, v: number, to: number, k: number, z: number, dt: number): [number, number] => {
    const c = 2 * Math.sqrt(k) * z;
    v += (k * (to - x) - c * v) * dt;
    return [x + v * dt, v];
  };
  const list: PersonSprite[] = [];
  let hoverId: string | null = null;
  const unTick = clock.onTick((dt, now) => {
    const ws = wantSpacing();
    if (!netOn && !rig.flying && Math.abs(ws - spacing) / spacing > 0.08) { spacing = ws; layoutDirty = true; }
    if (layoutDirty) relayout();
    // ripple: the wave front moves out from the user at ~420 m/s once the build starts
    if (rippleStart != null) ripple.value = (now - rippleStart) * 420;
    particles.time.value = now;
    const hv = rooms().hovered;
    hoverId = hv?.kind === 'person' ? hv.id : null;
    if (netOn) {
      net.tick();
      const q = rooms().filter.trim().toLowerCase();
      const g = rooms().graph;
      for (const [id, p] of sprites) {
        const np = net.pos(id);
        if (!np) continue;
        const P = g?.people[id];
        const pull = q && P && `${P.name} ${P.headline ?? ''} ${P.publicRole ?? ''}`.toLowerCase().includes(q) ? 0.35 : 1;
        p.tx = np.x * pull; p.tz = np.z * pull;
      }
    }
    const sub = Math.max(1, Math.ceil(dt / (1 / 90)));
    const h = dt / sub;
    list.length = 0;
    for (const p of sprites.values()) {
      for (let i = 0; i < sub; i++) {
        [p.x, p.vx] = spring(p.x, p.vx, p.tx, 38, 0.82, h);
        [p.y, p.vy] = spring(p.y, p.vy, p.ty, 30, 0.6, h);
        [p.z, p.vz] = spring(p.z, p.vz, p.tz, 38, 0.82, h);
        [p.s, p.vs] = spring(p.s, p.vs, p.ts, 90, 0.5, h);
      }
      p.a += (p.ta - p.a) * Math.min(1, dt * 7);
      p.lift += ((hoverId === p.id ? 1 : 0) - p.lift) * Math.min(1, dt * 12);
      p.hidden = dragging?.kind === 'person' && dragging.id === p.id;
      list.push(p);
    }
    for (const m of markers.values()) {
      for (let i = 0; i < sub; i++) [m.rise, m.vr] = spring(m.rise, m.vr, m.tr, 34, 0.55, h);
      m.alpha += (m.ta - m.alpha) * Math.min(1, dt * 6);
      m.opacity.value = m.alpha * Math.min(1, m.rise * 1.5);
      if (m.kind === 'event') {
        const beam = m.group.children[0], cap = m.group.children[1];
        beam.scale.y = Math.max(0.01, m.height * m.rise);
        cap.position.y = m.height * m.rise;
        cap.scale.setScalar(9 * Math.max(0.01, m.rise));
      } else {
        const d = m.group.getObjectByName('diamond')!;
        d.rotation.y = now * 0.6;
        d.position.y = 34 + Math.sin(now * 1.4 + m.spot.x) * 2.5;
        d.scale.set(7 * m.rise, 10 * m.rise, 7 * m.rise);
      }
    }
    youRing.scale.setScalar(30 + Math.sin(now * 1.8) * 2);
    { const ph = rooms().phase; rig.drift = ph === 'enter' || ph === 'candidates' ? 0.035 : ph === 'ready' && !rooms().selected && !rooms().highlight && rooms().view === 'map' ? 0.008 : 0; }
    { const ph = rooms().phase; const want = ph === 'building' ? 1 : ph === 'candidates' ? 0.55 : 0; scan.value += (want - scan.value) * Math.min(1, dt * 1.5); }
    cityFade.value += ((rooms().view === 'network' ? 1 : 0) - cityFade.value) * Math.min(1, dt * 3);
    rig.update(dt);
  });

  const fov = () => 2 * Math.tan((camera.fov * Math.PI) / 360);
  function draw() {
    const scale = fov() / H;
    people.pxScale.value = scale * PORTRAIT_PX / PORTRAIT_PX;
    particles.pxScale.value = scale;
    camera.updateMatrixWorld();
    people.write(list, camera, PORTRAIT_PX);
    // screen cache for picking, labels and the hover tag
    for (const p of list) {
      const s = project(v3.set(p.x, p.y + p.lift * 6, p.z));
      p.sx = s.x; p.sy = s.y; p.sz = v3.z; p.onScreen = s.ok && p.a > 0.01;
    }
    const s = rooms();
    const sel = s.selected;
    const focusLabels = new Set<string>();
    if (sel && s.graph) for (const e of connectionsOf(s.graph, sel)) focusLabels.add(otherEnd(e, sel).id);
    const ranked = [...markers.values()].filter((m) => m.kind === 'event').sort((a, b) => b.height - a.height).slice(0, 9).map((m) => m.id);
    // labels: the most important first, and none drawn over another
    const cands: { m: Marker; x: number; y: number; pri: number }[] = [];
    for (const m of markers.values()) {
      const topY = m.kind === 'event' ? m.height * m.rise : 34;
      const base = project(v3.set(m.spot.x, 0, m.spot.z));
      const top = project(v3.set(m.spot.x, topY, m.spot.z));
      m.sx = base.x; m.sy = base.y; m.topY = top.y; m.onScreen = base.ok && top.ok;
      const forced = sel?.id === m.id || focusLabels.has(m.id) || s.hovered?.id === m.id;
      const want = m.onScreen && m.alpha > 0.3 && m.rise > 0.4 && (forced || (!sel && (m.kind === 'place' || ranked.includes(m.id))));
      if (m.onScreen) m.label.style.transform = `translate3d(${top.x.toFixed(1)}px, ${top.y.toFixed(1)}px, 0)`;
      if (want) cands.push({ m, x: top.x, y: top.y, pri: (s.hovered?.id === m.id ? 1e6 : 0) + (sel?.id === m.id ? 1e5 : 0) + (forced ? 1e4 : 0) + (m.kind === 'event' ? m.height : 40) });
      else m.label.style.opacity = '0';
    }
    cands.sort((a, b) => b.pri - a.pri);
    const placed: [number, number, number, number][] = [];
    for (const c of cands) {
      const w = (c.m.lw ||= c.m.label.offsetWidth || 120), h = (c.m.lh ||= c.m.label.offsetHeight || 36);
      // events sit above their cap, places beside their diamond (see .wl-event / .wl-place)
      const r: [number, number, number, number] = c.m.kind === 'event' ? [c.x - w / 2, c.y - h - 12, w, h] : [c.x + 10, c.y - h / 2, w, h];
      const hit = placed.some((p) => r[0] < p[0] + p[2] + 4 && p[0] < r[0] + r[2] + 4 && r[1] < p[1] + p[3] + 2 && p[1] < r[1] + r[3] + 2);
      if (hit && c.pri < 1e4) { c.m.label.style.opacity = '0'; continue; }
      placed.push(r);
      c.m.label.style.opacity = String(Math.min(1, c.m.alpha));
    }
    if (tagFor) {
      const p = sprites.get(tagFor);
      if (p && p.onScreen) tag.style.transform = `translate3d(${p.sx.toFixed(1)}px, ${(p.sy + (PORTRAIT_PX * (1 + p.lift * 0.35)) / 2 + 8).toFixed(1)}px, 0)`;
    }
    arcs.update(clock.now, project);
    if (netOn) drawHulls();
    renderer.render(scene, camera);
  }

  const api: WorldApi = {
    activate() {
      setRenderer(draw);
      startLoop();
      setWorld(api);
      const w = window as unknown as { __rooms?: Record<string, unknown> };
      w.__rooms = { ...(w.__rooms ?? {}), world: api, backend, store: useRooms, camera: rig };
    },
    flyTo(n) {
      const p = posOf(n);
      if (!p) return;
      const cur = rig.current();
      rig.fly({ target: new THREE.Vector3(p.x, 0, p.z), distance: Math.min(cur.distance, n.kind === 'person' ? 520 : 760), tilt: Math.min(cur.tilt, 0.9) }, 6);
    },
    flyHome,
    pulse(nodes) {
      for (const n of nodes.slice(0, 24)) {
        if (n.kind === 'person') {
          const p = sprites.get(n.id);
          if (p) p.vs += 7;
        } else {
          const m = markers.get(n.id);
          if (m) m.vr += 2.2;
        }
        const at = posOf(n);
        if (at) particles.emit(new THREE.Vector3(0, PERSON_Y + 6, 0), new THREE.Vector3(at.x, 0, at.z), clock.now, 1.1);
      }
    },
    frame(nodes, rightPx = 0) {
      const pts = nodes.map(posOf).filter((p): p is THREE.Vector3 => !!p).map((p): [number, number] => [p.x, p.z]);
      if (!pts.length) return;
      // a selection card sits on the left
      const left = rooms().selected ? 350 : 0;
      frameXZ(pts, left, rightPx, { k: 5 });
    },
    pick,
    screenOf(n) {
      const p = posOf(n);
      if (!p) return null;
      const s = project(p);
      const r = host.getBoundingClientRect();
      return s.ok ? { x: s.x + r.left, y: s.y + r.top } : null;
    },
    viewBounds() {
      const t = rig.controls.target;
      const d = rig.current().distance;
      const half = d * Math.tan((camera.fov * Math.PI) / 360) * camera.aspect;
      const sw = toLatLng(origin, { x: t.x - half, z: t.z + half }), ne = toLatLng(origin, { x: t.x + half, z: t.z - half });
      return { south: sw.lat, west: sw.lng, north: ne.lat, east: ne.lng };
    },
    onIdle: (cb) => { const off = rig.onIdle(cb); return () => { off(); }; },
    setDragging(n) {
      dragging = n;
    },
    dispose() {
      unsub(); unTick(); ro.disconnect();
      host.removeEventListener('pointerdown', onDown, { capture: true });
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('rooms:path', onPath);
      clearRenderer(draw);
      rig.dispose();
      renderer.dispose();
      clearWorld(api);
    },
  };
  // establishing shot: the city waits, high and still, behind the entry screen
  rig.set({ target: new THREE.Vector3(0, 0, 0), distance: 3100, tilt: 0.62, heading: 0.5 });
  return api;
}

/** Admin areas and street furniture from the geocoder are not places anyone goes to. */
const NOT_VENUE = /^(city|town|village|hamlet|suburb|quarter|neighbou?rhood|borough|state|province|country|county|region|municipality|administrative|locality|island|defibrillator|bench|waste_basket|post_box|vending_machine|street_lamp|bus_stop|parking|toilets)$/i;
const isVenue = (kind: string) => !NOT_VENUE.test(kind.trim());

function convexHull(pts: [number, number][]): [number, number][] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [], upper: [number, number][] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}
