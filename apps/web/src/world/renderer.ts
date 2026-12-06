/**
 * The world: city, ground, people, events, places, arcs and particles, driven by the rooms store.
 * Rendered with three.js WebGPURenderer (falls back to WebGL 2 automatically).
 */
import * as THREE from 'three/webgpu';
import { float, mix, positionLocal, smoothstep, uniform, vec3, vec4, color, time, sin } from 'three/tsl';
import type { Edge, NodeRef } from '@rooms/core';
import { useRooms, rooms, type RoomsState } from '@/state/store';
import { clock } from '@/state/clock';
import { connectionsOf, eventTime, homeEvent, knows, otherEnd, pathBetween, refKey, sameRef } from '@/state/graph';
import { appearancesOf, indexOutEdges } from '@/state/appearances';
import { startDrag } from '@/ui/drag';
import { loadArea, groundMask, STAN_NEAR, STAN_COVERS, type Area } from './area';
import { enterXr, xrAvailable } from './xr/enter';
import type { XrPerson, XrPin, XrSnapshot, XrTie } from './xr/types';
import { buildCity, ripple, cityFade, ACCENT } from './buildings';
import { flat } from './light';
import { mountMapControls, type ViewMode } from './mapcontrols';
import { LANDMARKS, Skyline } from './skyline';
import { horizon, skyNode, sunDir } from './water';
import { buildGround, GROUND } from './ground';
import { Atlas, portraitSrc, initials } from './atlas';
import { PeopleLayer, type PersonSprite } from './people';
import { DotLayer, type DotIn } from './dots';
import { FlowLayer } from './flow';
import { Particles } from './particles';
import { Arcs, arcLift, type ArcSpec } from './arcs';
import { CityTiles } from './citytiles';
import { CameraRig, FLAT_TILT } from './camera';
import { arcSlot, dry, eventSpots, GTA, ringSlot, placeLatLng, setCityView, type Spot } from './layout';
import { STAN_HQ, toLatLng, toLocal, distanceM, type LatLng } from './projection';
import { clearRenderer, forcing, setCovered, setPaused, setRenderer, startLoop } from './loop';
import { clearWorld, setWorld, type WorldApi } from './instance';
import { NetworkLayout } from './network';
import { CityLayer } from './city';
import { GtaMap } from './gta';
import { inLayer, urlKey, useCity, type CityEvent } from '@/state/city';
import { companionReserve } from '@/ui/layout';

const EXTENT = 1600;
/** a point inside 100 Queens Quay E (Stan HQ): its building is tinted */
const HQ_BUILDING = { lat: 43.6435, lng: -79.3711 };
const PERSON_Y = 18;
const PORTRAIT_PX = 30;
/** the home camera heading; the venue-less arc fans out up-screen of the user from it */
const HOME_HEADING = 0.22;
/** ties drawn by default (your strongest); the rest show on hover */
const DEFAULT_TIES = 8;
/** an answer spread wider than this (m) frames its densest group, the rest get edge chips */
const SPREAD = 2800;
/** the group round the door (or the densest point) an answer frames (m) */
const GROUP = 1200;
/** event labels further than this (m) show only when they are part of what is open */
const FAR_LABEL = 10000;
const UP = Math.atan2(-Math.cos(HOME_HEADING), -Math.sin(HOME_HEADING));
const MASK = 2048;
/** fit(): points above this height are label anchors */
const LABEL_Y = 30;

interface Marker {
  id: string;
  /** the door an answer is about, in the city view: a tall, wide beam of light */
  beacon?: boolean;
  /** 0..1 eased toward the beacon look: a solid orange column, not a fading beam */
  solid: ReturnType<typeof uniform>;
  kind: 'event' | 'place';
  spot: Spot;
  group: THREE.Group;
  alpha: number; ta: number;
  /** label strength: 1, or less while the city view stands far up */
  lk: number;
  rise: number; vr: number; tr: number;
  /** measured label size, for overlap tests */
  lw?: number; lh?: number;
  /** the label spot used last frame: tried first, so labels hold still while the camera moves */
  lopt?: number;
  /** when the label was last measured (ms); a label measured hidden or before its font has no size */
  lAt?: number;
  /** where its label was drawn this frame (screen rect), null when hidden: labels are click targets */
  lr?: [number, number, number, number] | null;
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
  /** the GPU device (or WebGL context) was lost: the map cannot draw again and must be rebuilt */
  onLost?: () => void;
}

export async function createWorld(dom: WorldDom): Promise<WorldApi> {
  const { host, canvas } = dom;
  // `?gl=1` forces the WebGL 2 backend (what browsers without WebGPU get), for checking that path
  const forceWebGL = new URLSearchParams(location.search).get('gl') === '1';
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, alpha: false, forceWebGL });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(host.clientWidth, host.clientHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.VSMShadowMap; // soft penumbrae; PCFSoft is gone in this three
  renderer.toneMapping = THREE.NoToneMapping;
  await renderer.init();
  // a lost GPU device leaves a blank canvas under live DOM labels: hand it back so the map is rebuilt
  let lost = false, disposing = false;
  const onLost = (why: unknown) => { if (lost || disposing) return; lost = true; console.warn('map: graphics device lost, rebuilding', why); dom.onLost?.(); };
  (renderer as unknown as { onDeviceLost: (i: unknown) => void }).onDeviceLost = onLost;
  // three ignores a device loss it reads as "destroyed"; any loss we did not cause ourselves counts
  (renderer.backend as unknown as { device?: { lost: Promise<{ message: string; reason: string }> } }).device?.lost.then((info) => onLost(info.message || info.reason));
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); onLost('webgl context lost'); });
  const backend = (renderer.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';

  /** render on demand (see `asleep`): until this time the map updates and draws every frame */
  let wakeUntil = performance.now() + 4000;
  const wake = (ms = 1500) => { wakeUntil = Math.max(wakeUntil, performance.now() + ms); };
  /**
   * Something is still easing to where it is going (faces fanning, people moving, fades): the map stays
   * awake until a frame finds it landed, however long frames take to come (a hidden or covered window
   * gets none, and a timer alone would let the map sleep with faces caught mid-way). Capped, so a value
   * that never quite lands cannot keep it awake for good.
   */
  let restless = false, restlessFrames = 0;
  const stir = () => { restless = true; wake(300); };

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
  // the shadow map is drawn only when what casts it or the sun's frame changes (see shadowKey)
  sun.shadow.autoUpdate = false;
  sun.shadow.needsUpdate = true;
  /**
   * Effects tier. `high` by default: bloom, 4096 shadows, full pixel ratio (up to 2). `low` (`?fx=low`,
   * or the last-resort automatic drop below ~20 fps): no bloom, 2048 shadows, pixel ratio 1.5 (1.25 on
   * a large high-DPI canvas).
   */
  const params = new URLSearchParams(location.search);
  const fxForced = params.get('fx') === 'low' || params.get('fx') === 'high';
  let fx = params.get('fx') === 'low' ? 'low' : 'high';
  if (fx === 'high') renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const lowRatio = () => {
    const dpr = window.devicePixelRatio || 1;
    return dpr >= 2 && host.clientWidth * host.clientHeight >= 1.1e6 ? 1.25 : Math.min(dpr, 1.5);
  };
  const lowFx = () => {
    fx = 'low';
    glow = null;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.needsUpdate = true;
    renderer.setPixelRatio(lowRatio());
    renderer.setSize(host.clientWidth, host.clientHeight, false);
    stripGlow();
  };
  /**
   * Without the bloom pass there is no emissive target: a material that still writes one compiles a
   * fragment stage with no outputs, its pipeline fails and takes the whole frame's command buffer
   * with it (a blank map). On the low tier every glow output is dropped, including from things made
   * later (rooms, faces, ties): swept again about once a second.
   */
  let glowSweptAt = 0;
  function stripGlow() {
    glowSweptAt = performance.now();
    scene.traverse((o) => {
      const ms = (o as THREE.Mesh).material;
      for (const m of (Array.isArray(ms) ? ms : ms ? [ms] : []) as (THREE.Material & { mrtNode?: unknown })[]) {
        if (m.mrtNode) { m.mrtNode = null; m.needsUpdate = true; }
      }
    });
  }
  /**
   * No bloom on any tier: the map is drawn crisp (glow read as decoration). Materials that still write
   * an emissive output are stripped of it (see stripGlow), on every tier.
   */
  let glow: THREE.RenderPipeline | null = null;
  if (fx === 'low') lowFx();
  /**
   * Frame-time probe: real frames (requestAnimationFrame to requestAnimationFrame), the last 240 kept
   * for `__rooms.fps()`. Unless `?fx=` was given, frames over 50 ms (under 20 fps) for 3 s in a row
   * drop the tier to low once, as a last resort (a stall over 250 ms, e.g. a hidden tab, neither counts nor resets).
   */
  const frames: number[] = [];
  let tilesBusy = () => false;
  let lastDraw = 0, slowFor = 0;
  /** frames drawn so far (window.__rooms.draws()): a map left alone must not move this */
  let drawn = 0;
  function probe() {
    drawn++;
    const t =performance.now(), gap = lastDraw ? t - lastDraw : 0;
    lastDraw = t;
    if (!gap || gap > 250) return;
    frames.push(gap); if (frames.length > 240) frames.shift();
    if (fx !== 'high' || fxForced || document.visibilityState !== 'visible') return;
    // tiles streaming in cost a few frames each; judge the tier on the steady state
    if (tilesBusy()) { slowFor = 0; return; }
    // the mean of the last 30 frames, so one quick frame among slow ones does not reset the count
    const recent = frames.slice(-30), mean = recent.reduce((x, y) => x + y, 0) / recent.length;
    slowFor = mean > 50 ? slowFor + gap : 0;
    if (slowFor > 3000) { console.info(`[world] frames over 50 ms for 3 s: effects tier dropped to low`); lowFx(); }
  }
  const fpsReport = () => {
    const a = [...frames].sort((x, y) => x - y), q = (k: number) => a[Math.min(a.length - 1, Math.floor(a.length * k))] ?? 0;
    return { tier: fx, frames: a.length, fps: a.length ? +(1000 / (a.reduce((x, y) => x + y, 0) / a.length)).toFixed(1) : 0, medianMs: +q(0.5).toFixed(1), p95Ms: +q(0.95).toFixed(1) };
  };
  // the sky: haze at the horizon, a little cooler overhead; the fog is the horizon's colour
  scene.backgroundNode = skyNode();
  horizon((scene.fog as THREE.Fog).color);
  sunDir.value.copy(sun.position).normalize();

  let ground = buildGround(null, EXTENT);
  scene.add(ground);
  let city: THREE.Mesh | null = null;
  let origin: LatLng = STAN_HQ;
  let areaFor: LatLng | null = null;
  // no wave: the city stands at once (the front is set far past everything, so all of it has risen)
  ripple.value = 1e7;
  /** R channel of the ground mask: water */
  let wetMask: Uint8ClampedArray | null = null;
  const wet = (x: number, z: number) => {
    if (!wetMask) return false;
    const k = MASK / (2 * EXTENT);
    const px = Math.floor((x + EXTENT) * k), pz = Math.floor((z + EXTENT) * k);
    if (px < 0 || pz < 0 || px >= MASK || pz >= MASK) return false;
    return wetMask[(pz * MASK + px) * 4] > 128;
  };

  /** the area the city was last built from (the headset table builds its model from it) */
  let lastArea: Area | null = null;
  async function loadCity(o: LatLng) {
    if (areaFor && distanceM(areaFor, o) < 150) return;
    areaFor = o;
    // first frames: the pre-warmed downtown file re-anchored here (instant), so the city stands at once;
    // the live area for this spot (an Overpass query, ~15 s cold) replaces it when it lands
    const d = distanceM(o, STAN_HQ);
    if (d >= STAN_NEAR && d < STAN_COVERS) await buildArea(o, true);
    if (areaFor === o) await buildArea(o, false);
  }
  async function buildArea(o: LatLng, quick: boolean) {
    try {
      const area = await loadArea(o, quick);
      if (areaFor !== o) return;
      // the modelled landmarks (./skyline.ts) stand where their footprints would
      const lm = Object.values(LANDMARKS).map((l) => ({ ...toLocal(o, l), r: l.clear }));
      area.buildings = area.buildings.filter((b) => {
        let x = 0, z = 0; const n = b.ring.length / 2;
        for (let i = 0; i < b.ring.length; i += 2) { x += b.ring[i]; z += b.ring[i + 1]; }
        return !lm.some((l) => Math.hypot(x / n - l.x, z / n - l.z) < l.r);
      });
      const mesh = buildCity(area, EXTENT, toLocal(o, HQ_BUILDING));
      const mask = groundMask(area, EXTENT, MASK);
      wetMask = mask.getContext('2d')!.getImageData(0, 0, MASK, MASK).data;
      const g = buildGround(mask, EXTENT);
      lastArea = area;
      if (city) { scene.remove(city); city.geometry.dispose(); }
      scene.remove(ground);
      city = mesh;
      ground = g;
      scene.add(ground, city);
      host.dataset.city = quick ? "quick" : "1";
      wake();
    } catch (e) {
      if (!quick) console.warn('city unavailable', e);
    }
  }
  loadCity(origin);
  // the downtown skyline, out past the city round you (built a slice per frame, never in the way of ready)
  const skyline = new Skyline(scene, EXTENT);
  const ORIGIN0 = new THREE.Vector3(0, 0, 0);
  skyline.load(origin);
  /** the rest of the City of Toronto, tiled round the view */
  const cityTiles = new CityTiles(scene, skyline.material);
  tilesBusy = () => cityTiles.busy;
  cityTiles.load(origin);

  // the user's own ground marker
  const youRing = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 96).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: '#d4552a', transparent: true, opacity: 0.32, depthWrite: false }));
  youRing.position.y = 0.6;
  youRing.renderOrder = 2;
  // no ground halo under you: your face's solid ring and the "You" pill mark you

  const atlas = new Atlas(1024);
  const people = new PeopleLayer(atlas, 2048);
  scene.add(people.shadows, people.sprite);
  const particles = new Particles();
  scene.add(particles.sprite);
  /** people on the city map as dots, and ties as flowing light (both GPU-instanced) */
  const dots = new DotLayer(4096, atlas);
  scene.add(dots.xray, dots.solid);
  const flow = new FlowLayer(240);
  scene.add(flow.sprite);
  const accentLin = new THREE.Color(ACCENT);
  // ties run from a warm neutral at a person to the accent at a door (or accent between two people)
  const neutralLin = new THREE.Color('#a39a8f');
  const tintOf = (n: NodeRef): THREE.Color => (n.kind === 'person' ? neutralLin : accentLin);
  const arcs = new Arcs(dom.svg, host, tintOf);

  /* ---------- the city layer (opt-in): every Toronto tech event as a quiet bead ---------- */
  const cityLayer = new CityLayer(scene, dom.labels);
  /** the GTA under the city view: lake, freeways, town names */
  const gta = new GtaMap(scene, dom.labels, EXTENT * 0.95);
  void gta.prefetch().catch(() => {});
  gta.onChange = () => wake(400);
  cityLayer.onOpen = (e) => { useCity.getState().openEvent(e); api.flyToCity(e.id, undefined, e); };
  cityLayer.onHover = (k) => useCity.getState().hover(k);
  let cityDirty = true;
  /** the city view is on (see setView) */
  let cityView = false;
  /** the person page's ties (see WorldApi.highlightPerson) */
  let personFocus: { id: string; toViewer: 'orange' | 'grey'; others: 'orange' | 'grey' } | null = null;
  /** StreetPass ties (WorldApi.setPassTies), by person */
  let passTies: Map<string, { strength: 'brief' | 'talked' | 'hung out'; eventId?: string }> | null = null;
  /** screen px covered by UI on each side (WorldApi.setInsets); null until the UI says */
  let uiInsets: { left: number; right: number; top: number; bottom: number } | null = null;
  /** 2D (straight down) or 3D (pitched): the user's choice, kept for the session */
  // the map always opens in 3D (the white city standing up is the first thing anyone should see);
  // 2D is a choice for this visit, not something a reload brings back
  let viewMode = '3d' as ViewMode;
  try { sessionStorage.removeItem('doors.viewMode'); } catch { /* private mode */ }
  rig.flat = viewMode === '2d';
  /** the pitch the camera last landed at: zooming far out eases it flatter, zooming back in returns to it */
  let pitchGoal = 1.12;
  let wasFlying = false;
  const mapUi = mountMapControls(host, {
    mode: (m) => setViewMode(m),
    north: () => { camNote('compass: north up'); const s = rig.destination(); rig.glide({ ...s, heading: 0 }, 0.6); },
    home: () => { camNote('home button'); flyHome(); },
    turn: (rad) => rig.turn(rad),
    xr: { available: xrAvailable, enter: () => enterXr({ snapshot: xrSnapshot, pause: (on) => { inXr = on; setPaused(on || pausedByUi); } }) },
  });
  rig.onTurned = () => mapUi.turned();
  mapUi.setMode(viewMode);
  mapUi.setVisible(false);
  let mapUiOn = false, dockAt = 0;
  function setViewMode(m: ViewMode) {
    if (m === viewMode) return;
    viewMode = m;
    mapUi.setMode(m);
    rig.userTilted = false;
    const cur = rig.destination();
    // the same centre and about the same ground: straight down stands a little closer than pitched
    const tilt = m === '2d' ? FLAT_TILT : cityView ? Math.min(1.12, cityMaxTilt(cur.distance) - 0.02) : 0.84;
    const distance = m === '2d' ? cur.distance * 0.82 : cur.distance / 0.82;
    if (m === '3d') pitchGoal = cityView ? 1.12 : 0.84;
    rig.flat = false; // the switch itself pitches
    camNote(`view mode: ${m}`);
    rig.glide({ target: cur.target, distance, tilt, heading: cur.heading }, 0.6);
    rig.flat = m === '2d';
  }
  function syncCity() {
    cityDirty = false;
    const c = useCity.getState(), s = rooms();
    // events already standing as your rooms keep their own pillar
    const skip = new Set<string>();
    if (s.graph) for (const e of Object.values(s.graph.events)) if (e.url) skip.add(e.url);
    cityLayer.setEvents(c.filter === 'all' ? c.events : c.events.filter((e) => inLayer(e, c.filter)), origin, wet, skip);
    cityLayer.setTime(s.timeCursor);
  }
  const unsubCity = useCity.subscribe((c, prev) => {
    wake();
    if (c.events !== prev.events || c.filter !== prev.filter) cityDirty = true;
    if (c.hovered !== prev.hovered) cityLayer.hovered = c.hovered;
  });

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
    const solid = uniform(0);
    if (kind === 'event') {
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
      const y = positionLocal.y;
      m.colorNode = mix(upcoming ? color('#ffffff') : color(ACCENT), color(ACCENT), solid);
      // a beacon is a slim column of the accent, soft and fading toward its top (never a slab)
      m.opacityNode = mix(float(1).sub(y).pow(1.35).mul(upcoming ? 0.95 : 0.72), mix(float(0.8), float(0.12), y.pow(0.8)), solid).mul(opacity);
      const beam = new THREE.Mesh(pillarGeo, m);
      beam.scale.set(7, 1, 7);
      beam.renderOrder = 3;
      const capM = new THREE.MeshLambertNodeMaterial({ transparent: true });
      capM.colorNode = mix(upcoming ? color('#ffffff') : color(ACCENT), color(ACCENT), solid);
      capM.emissiveNode = upcoming ? vec3(0.25, 0.25, 0.25) : vec3(ACCENT.r * 0.45, ACCENT.g * 0.45, ACCENT.b * 0.45);
      capM.opacityNode = opacity;
      const cap = new THREE.Mesh(capGeo, capM);
      cap.scale.setScalar(5.2);
      cap.name = 'cap';
      const dm = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
      dm.colorNode = color(ACCENT);
      const r = positionLocal.xz.length();
      dm.opacityNode = smoothstep(1, 0.86, r).mul(mix(float(0.1), float(0.34), smoothstep(0.75, 0.98, r))).mul(opacity); // still: no breathing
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
      d.name = 'diamond'; // no shadow: it spins, and the shadow map is not redrawn every frame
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
    return { id, kind, spot, group, solid, alpha: 0, ta: 0, lk: 1, rise: 0, vr: 0, tr: 0, height: 80, label, opacity, sx: 0, sy: 0, topY: 0, onScreen: false, revealedAt: clock.now };
  }

  /* ---------- people ---------- */
  const sprites = new Map<string, PersonSprite>();
  const noPortraits: PersonSprite[] = [];
  const me = (): PersonSprite | null => { const g = rooms().graph; return g ? sprites.get(g.meId) ?? null : null; };
  function spriteFor(id: string, name: string, photo: string | null, x: number, z: number): PersonSprite {
    let p = sprites.get(id);
    if (!p) {
      p = { id, tile: atlas.slot(id, name, photo), x, y: 0, z, vx: 0, vy: 0, vz: 0, tx: x, ty: PERSON_Y, tz: z, s: 0, vs: 0, ts: 1, a: 0, ta: 1, ring: 0, lift: 0, hidden: false, sx: 0, sy: 0, sz: 0, onScreen: false, da: 0, tda: 0, tier: 0, em: 0, tem: 0, born: -1, bx: 0, by: 0, bz: 0, ox: 0, oy: 0, oz: 0, so: 1, rank: 0, pop: 0 };
      sprites.set(id, p);
    }
    return p;
  }

  /** the city map draws people as screen-sized faces in stacks (dots.ts); the network view keeps its portraits */
  const dotsOn = () => cityView && !netOn;
  const dotClock = () => performance.now() / 1000;
  /** a face's diameter (px): a little smaller far out, a little larger close in, within bounds */
  let faceBase = 26;
  /** people are the hero: you largest, then people you know, one hop, everyone else */
  const TIER_PX = [0.78, 1, 1.24, 1.5];
  const dotPx = (p: PersonSprite) => faceBase * TIER_PX[p.tier] * (p.tda > 0.05 && p.da < 0.95 ? 1 - 0.22 * Math.min(1, (1 - p.da) / 0.7) : 1) * (1 + p.em * 0.22) * (1 + p.lift * 0.18) * popSize(p) * (p.of ? 0.86 : 1);
  /** a face's arrival: eased 0..1 (out-cubic) over POP seconds; with reduced motion only the fade, no scale */
  const POP = 0.25;
  const reduceMotion = typeof window !== 'undefined' && !!window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const popE = (p: PersonSprite) => (p.pop >= 1 ? 1 : 1 - (1 - p.pop) ** 3);
  const popSize = (p: PersonSprite) => (p.pop >= 1 || reduceMotion?.matches ? 1 : 0.78 + 0.22 * popE(p));
  /**
   * Where a face is drawn in the world: its place plus its stack or fan offset. An offset that would put
   * it under the ground (a fan's lower rows, close in) slides it along the camera's ray instead, so it
   * lands on the same pixel, still above the street (a clamped height would draw it somewhere else).
   */
  const faceAt = (p: PersonSprite, out: THREE.Vector3, lift = 0) => {
    out.set(p.x + p.ox, p.y + 6 + p.oy + lift * 6, p.z + p.oz);
    const cp = camera.position;
    if (out.y < 4 && cp.y > 4) { const t = (cp.y - 4) / (cp.y - out.y); out.set(cp.x + (out.x - cp.x) * t, 4, cp.z + (out.z - cp.z) * t); }
    return out;
  };
  let births = 0;
  /** a face's arrival: from the panel's edge, where the agents work, along a lifted arc to its place */
  function bear(p: PersonSprite, k: number) {
    // no flight and no landing ripple: a new face fades in where it stands
    void k;
    p.born = -1;
  }
  const dotPool: DotIn[] = [];
  /** answer people shown as an edge chip: their face and name stay off the map (chip only) */
  const chipped = new Set<string>();
  const dotList: DotIn[] = [];
  const stackV = new THREE.Vector3(), camRight = new THREE.Vector3(), camUp = new THREE.Vector3();
  const stackCells = new Map<string, { x: number; y: number; head: PersonSprite; members: PersonSprite[] }[]>();
  const stackList: PersonSprite[] = [];
  /** where each face would stand on screen this frame, before stacking */
  const stackAt = new Map<PersonSprite, [number, number]>();
  /** faces shown on a stack before the rest fold into its "+N" chip */
  const STACK = 3;
  /** each face in a stack sits this many face widths right of the one above it */
  const STACK_STEP = 0.58;
  /** a stack fanned out by a click on its chip; it folds again when the zoom moves on */
  let fanned: { id: string; d: number } | null = null;
  /**
   * Coming in on a group, its faces fan out round their place into a honeycomb, as far as the room to
   * the next group allows (so no two fans touch): partly mid-zoom, fully close in, names under the faces
   * once there is room. Eased per stack, so nothing pops. FAN_MAX faces (two rings) until the group's
   * "+N more" chip opens it to FAN_OPEN.
   */
  const FAN_MAX = 19;
  /** honeycomb slots, unit spacing: the centre, then each ring of 6r */
  const HEX: [number, number][] = [[0, 0]];
  for (let r = 1; r <= 4; r++) for (let i = 0; i < 6 * r; i++) {
    const c = Math.floor(i / r), t = (i % r) / r;
    const a0 = (c * Math.PI) / 3 - Math.PI / 2, a1 = ((c + 1) * Math.PI) / 3 - Math.PI / 2;
    HEX.push([(Math.cos(a0) * (1 - t) + Math.cos(a1) * t) * r, (Math.sin(a0) * (1 - t) + Math.sin(a1) * t) * r]);
  }
  const ringsFor = (n: number) => (n <= 1 ? 0 : n <= 7 ? 1 : n <= 19 ? 2 : n <= 37 ? 3 : 4);
  /** per stack head: how far it is fanned (f) and how far its names are in (n), eased */
  const fanEase = new Map<string, { f: number; n: number }>();
  /** this frame's fans: their place on screen and who is in them */
  const fans: { head: string; ax: number; ay: number; fe: number; ne: number; ids: string[] }[] = [];
  /** people standing in a fan this frame (by id): their ties start from their own face */
  const fanK = new Map<string, number>();
  // event labels hang from their door on a thin leader with a small pin at the foot of the label's line
  const leaderSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  Object.assign(leaderSvg.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' } as Partial<CSSStyleDeclaration>);
  const leaderPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  Object.assign(leaderPath.style, { fill: 'none', stroke: 'rgba(38,38,44,0.45)', strokeWidth: '1', strokeLinecap: 'round' } as Partial<CSSStyleDeclaration>);
  const leaderPins = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  Object.assign(leaderPins.style, { fill: '#d4552a', stroke: '#fff', strokeWidth: '1.5' } as Partial<CSSStyleDeclaration>);
  // a fan's faces hang off their shared place on thin leaders
  const fanPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  Object.assign(fanPath.style, { fill: 'none', stroke: 'rgba(38,38,44,0.32)', strokeWidth: '1', strokeLinecap: 'round' } as Partial<CSSStyleDeclaration>);
  leaderSvg.append(fanPath, leaderPath, leaderPins);
  dom.labels.prepend(leaderSvg);
  const chipPool: HTMLButtonElement[] = [];
  const namePool: HTMLDivElement[] = [];
  const chipFor = (i: number) => {
    let b = chipPool[i];
    if (!b) {
      b = document.createElement('button');
      b.type = 'button';
      Object.assign(b.style, { position: 'absolute', left: '0', top: '0', height: '20px', padding: '0 7px', borderRadius: '999px', border: 'none', font: '600 11px/20px Inter, system-ui, sans-serif', color: '#3c3c44', background: 'rgba(255,255,255,0.94)', boxShadow: '0 1px 3px rgba(20,20,30,0.18), inset 0 0 0 1px rgba(20,20,30,0.08)', cursor: 'pointer', opacity: '0', transition: 'opacity 0.25s', fontVariantNumeric: 'tabular-nums', willChange: 'transform' } as Partial<CSSStyleDeclaration>);
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = b!.dataset.head;
        if (!id) return;
        if (fanned?.id === id) { fanned = null; return; }
        // fly in on the group (no further than it needs) and open it
        const h = sprites.get(id), cur = rig.destination();
        const distance = Math.min(cur.distance, Math.max(260, cur.distance * 0.45));
        fanned = { id, d: distance };
        if (h) { camNote('fan: fly to group'); rig.glide({ ...cur, target: new THREE.Vector3(h.x, 0, h.z), distance }, 0.9); }
      });
      dom.labels.appendChild(b);
      chipPool[i] = b;
    }
    return b;
  };
  const nameFor = (i: number) => {
    let d = namePool[i];
    if (!d) {
      d = document.createElement('div');
      Object.assign(d.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none', whiteSpace: 'nowrap', font: '600 11.5px Inter, system-ui, sans-serif', color: '#26262c', textShadow: '0 0 4px #fff, 0 0 2px #fff, 0 0 1px #fff', opacity: '0', transition: 'opacity 0.25s', willChange: 'transform' } as Partial<CSSStyleDeclaration>);
      dom.labels.appendChild(d);
      namePool[i] = d;
    }
    return d;
  };
  /** who heads a stack: you, then the answer's people, then people you know, one hop, outside */
  const stackPri = (p: PersonSprite) => (p.of ? 20 : 0) + (p.tier === 3 ? 0 : 10) +(p.tem > 0.5 ? 0 : 5) + (p.tier === 2 ? 0 : p.tier === 1 ? 1 : 2);
  const byPri = (a: PersonSprite, b: PersonSprite) => stackPri(a) - stackPri(b) || (a.id < b.id ? -1 : 1);
  /**
   * People stay at their true place. Faces that land on the same spot at this zoom stack: up to
   * STACK overlap a little (the most relevant on top) and the rest fold into a "+N" chip; a click on
   * the chip fans the stack into a compact ring. Zooming in pulls the places apart on screen, so stacks
   * split on their own. Offsets and stack membership ease, so faces glide rather than pop.
   */
  function stackPeople(dt: number) {
    const d = rig.current().distance;
    faceBase = Math.min(36, Math.max(24, 36 - Math.log2(Math.max(1, d / 1200)) * 3.2));
    // judged on where the camera is going, so the fly-in that opens a group does not close it
    if (fanned && Math.abs(Math.log(rig.destination().distance / fanned.d)) > 0.4) fanned = null;
    camRight.setFromMatrixColumn(camera.matrixWorld, 0);
    camUp.setFromMatrixColumn(camera.matrixWorld, 1);
    stackCells.clear();
    stackAt.clear();
    stackList.length = 0;
    for (const p of list) if (p.da > 0.003 && !p.hidden) stackList.push(p);
    stackList.sort(byPri);
    const stacks: { x: number; y: number; head: PersonSprite; members: PersonSprite[] }[] = [];
    for (const p of stackList) {
      stackV.set(p.x, p.y + 6, p.z).project(camera);
      const sx = (stackV.x * 0.5 + 0.5) * W, sy = (-stackV.y * 0.5 + 0.5) * H;
      // people you know or can reach stack when their faces would touch; outside people fold into a
      // nearby stack from further away until you are close in, so the map stays a few clean stacks
      const far = d > 2200;
      // with an answer open, everyone it is not about steps back into a few quiet stacks at any zoom
      const back = p.tda < 0.95 && p.tier !== 3;
      const R = faceBase * (back ? 4.5 : p.tier === 0 && p.tem < 0.5 ? (far ? 5 : 1.4) : far ? 3 : 1.15);
      const gx = Math.floor(sx / 32), gy = Math.floor(sy / 32);
      let hit: (typeof stacks)[number] | null = null;
      const span = Math.ceil(R / 32);
      if (stackV.z < 1) for (let i = -span; i <= span && !hit; i++) for (let j = -span; j <= span && !hit; j++) {
        for (const c of stackCells.get(`${gx + i},${gy + j}`) ?? []) if (Math.hypot(c.x - sx, c.y - sy) < R) { hit = c; break; }
      }
      stackAt.set(p, [sx, sy]);
      if (hit) hit.members.push(p);
      else {
        const c = { x: sx, y: sy, head: p, members: [p] };
        stacks.push(c);
        const key = `${gx},${gy}`;
        (stackCells.get(key) ?? stackCells.set(key, []).get(key)!).push(c);
      }
    }
    // one cluster, one stack: stacks whose drawn faces (and chip) would touch fold into the more
    // relevant one, so the map never shows piles of faces or two chips side by side
    const box = (c: (typeof stacks)[number]): [number, number, number, number] => {
      const k0 = Math.min(c.members.length, c.members.length === STACK + 1 ? STACK + 1 : STACK);
      const r = (faceBase * TIER_PX[c.head.tier]) / 2;
      const chipW = c.members.length > k0 ? 34 : 0;
      return [c.x - r, c.y - r, r * 2 + (k0 - 1) * faceBase * STACK_STEP + chipW, r * 2];
    };
    const kept: { c: (typeof stacks)[number]; b: [number, number, number, number] }[] = [];
    for (const c of stacks) {
      const b = box(c);
      const into = fanned ? null : kept.find((o) => b[0] < o.b[0] + o.b[2] + 6 && o.b[0] < b[0] + b[2] + 6 && b[1] < o.b[1] + o.b[3] + 4 && o.b[1] < b[1] + b[3] + 4);
      if (into) { into.c.members.push(...c.members); into.b = box(into.c); }
      else kept.push({ c, b });
    }
    stacks.length = 0;
    for (const o of kept) { o.c.members.sort(byPri); stacks.push(o.c); }
    const k = Math.min(1, dt * 7);
    let chips = 0;
    fans.length = 0;
    fanK.clear();
    // fans open as you come in: none far out, and fully from about 1.2 km
    const gate = Math.min(1, Math.max(0, (2400 - d) / 1200));
    // coming in, a crowd split over neighbouring stacks fans as one group: the bigger stack takes in
    // the smaller ones inside its fan (never yours: you stay apart, your own face)
    if (gate > 0) {
      const order = [...stacks].sort((a, b) => b.members.length - a.members.length);
      const gone = new Set<(typeof stacks)[number]>();
      for (const c of order) {
        if (gone.has(c) || c.head.tier === 3 || c.members.length < 2) continue;
        for (const o of order) {
          if (o === c || gone.has(o) || o.head.tier === 3 || o.members.length > c.members.length) continue;
          const reach = ringsFor(Math.min(c.members.length + o.members.length, FAN_MAX)) * faceBase * 1.3 + faceBase * 0.6;
          if (Math.hypot(o.x - c.x, o.y - c.y) < reach) { c.members.push(...o.members); gone.add(o); }
        }
        c.members.sort(byPri);
      }
      if (gone.size) { const keep = stacks.filter((c) => !gone.has(c)); stacks.length = 0; stacks.push(...keep); }
    }
    // fans pack without overlap: each group's faces take honeycomb slots round its place, skipping any
    // slot that would touch a face already placed (you first) or a label; what does not fit is "+N more"
    const occ: [number, number, number][] = [];
    const labelRects: [number, number, number, number][] = [];
    for (const m of markers.values()) if (m.lr) labelRects.push(m.lr);
    const free = (x: number, y: number, r: number) =>
      !occ.some(([ox, oy, or]) => Math.hypot(ox - x, oy - y) < or + r + 3) &&
      !labelRects.some(([rx, ry, rw, rh]) => x + r > rx && x - r < rx + rw && y + r > ry && y - r < ry + rh);
    // names under the faces once close in
    const nameRoom = Math.min(1, Math.max(0, (900 - d) / 300));
    let settling = false;
    const ordered = [...stacks].sort((a, b) => stackPri(a.head) - stackPri(b.head) || b.members.length - a.members.length);
    for (const c of ordered) {
      const n = c.members.length, open = fanned?.id === c.head.id && n > 1;
      // never a "+1": one more face is cleaner than a chip
      const shown = n === STACK + 1 ? n : STACK;
      const sz = faceBase;
      // a face standing alone keeps its place, unless a fan already took it: then it steps to the
      // nearest free slot (on a leader) rather than drawing over someone
      const r0 = Math.max(sz * TIER_PX[c.head.tier], dotPx(c.head)) / 2;
      const pushed = n === 1 && gate > 0 && !free(c.x, c.y, r0);
      const fanning = (n > 1 && (gate > 0 || open)) || pushed;
      const prev = fanEase.get(c.head.id) ?? { f: 0, n: 0 };
      const fe = prev.f + ((fanning ? 1 : 0) - prev.f) * k, ne = prev.n + ((fanning || n === 1 ? nameRoom : 0) - prev.n) * k;
      fanEase.set(c.head.id, { f: fe, n: ne });
      if (Math.abs((fanning ? 1 : 0) - fe) > 0.01 || Math.abs((fanning || n === 1 ? nameRoom : 0) - ne) > 0.01) settling = true;
      // one ring mid-zoom, two close in, four once opened; spaced for the largest face so none touch
      const maxRing = open ? 4 : gate >= 0.5 ? 2 : 1;
      const slots = 1 + 3 * maxRing * (maxRing + 1);
      const big = c.members.reduce((m, p) => Math.max(m, TIER_PX[p.tier]), 1);
      const sp = nameRoom > 0.5 && fanning ? Math.max(sz * big * 1.3, 64) : sz * big * 1.1;
      const sy = nameRoom > 0.5 && fanning ? 1.25 : 1;
      const at: ([number, number] | null)[] = [];
      if (n === 1 && !pushed) occ.push([c.x, c.y, r0]);
      let placed = 0, low = 0;
      c.members.forEach((p, i) => {
        // room for the face as drawn (an answer's people and the hovered face are drawn larger)
        const r = Math.max(sz * TIER_PX[p.tier], dotPx(p)) / 2;
        let slot: [number, number] | null = null;
        if (fanning) {
          for (let j = 0; j < slots && !slot; j++) {
            const x = c.x + HEX[j][0] * sp, y = c.y + HEX[j][1] * sp * sy;
            if (free(x, y, r + (nameRoom > 0.5 ? 2 : 0))) slot = [HEX[j][0] * sp, HEX[j][1] * sp * sy];
          }
          if (slot) { occ.push([c.x + slot[0], c.y + slot[1], r]); placed++; low = Math.max(low, slot[1] + r); }
        } else if (i < shown) occ.push([c.x + Math.min(i, shown - 1) * sz * STACK_STEP, c.y, r]);
        at.push(slot);
      });
      c.members.forEach((p, i) => {
        // collapsed: fanned enough that each of the top faces reads as a photo, not a sliver
        const cx = Math.min(i, shown - 1) * sz * STACK_STEP;
        const slot = at[i];
        let ox = cx, oy = 0;
        if (slot) { ox = cx + (slot[0] - cx) * fe; oy = slot[1] * fe; }
        const show = fanning ? (slot ? 1 : 0) : i < shown ? 1 : 0;
        // offsets are from the stack's head as drawn: every member sits at a fixed step from it
        const st = stackAt.get(p);
        if (st) { ox += c.x - st[0]; oy += c.y - st[1]; }
        const wpp = camera.position.distanceTo(stackV.set(p.x, p.y, p.z)) * (fov() / H);
        const tx = (camRight.x * ox - camUp.x * oy) * wpp, ty = (camRight.y * ox - camUp.y * oy) * wpp, tz = (camRight.z * ox - camUp.z * oy) * wpp;
        // still on its way: the map stays awake until it has landed (it renders on demand)
        if (Math.abs(tx - p.ox) + Math.abs(ty - p.oy) + Math.abs(tz - p.oz) > wpp * 0.5 || Math.abs(show - p.so) > 0.02) settling = true;
        p.ox += (tx - p.ox) * k; p.oy += (ty - p.oy) * k; p.oz += (tz - p.oz) * k;
        p.so += (show - p.so) * k;
        // a face drawn on screen gets its photo first (the portrait queue is three at a time)
        if (show && p.onScreen) atlas.promote(p.of ?? p.id);
        p.rank = i;
        p.head = c.head.id;
        if (fanning && slot) fanK.set(p.id, fe);
      });
      // close in, everyone placed is named, a face standing alone too
      if (placed > 1 || pushed || (n === 1 && nameRoom > 0.5)) fans.push({ head: c.head.id, ax: c.x, ay: c.y, fe, ne, ids: c.members.filter((_, i) => at[i]).map((p) => p.id) });
      const more = fanning ? n - placed : n - shown;
      if (more > 0) {
        const b = chipFor(chips++);
        b.dataset.head = c.head.id;
        if (fanning) {
          // pinned to the fan's outer edge: under it (below the names) if that is free, else the first
          // free spot round its rim; never out among other groups, where it reads as theirs
          b.dataset.last = '';
          b.textContent = `+${more} more`;
          b.title = `${n} people here: show more`;
          const nameH = ne > 0.5 ? 15 : 0;
          // a chip is a pill about 64 x 20: three small discs along it
          const pill = (x: number, y: number) => free(x - 22, y, 10) && free(x, y, 10) && free(x + 22, y, 10);
          // the group's faces, lowest first: the chip goes just under one of them (under its name), else
          // just beside one, so it always touches its own group
          const faces: [number, number, number][] = [];
          c.members.forEach((p, i) => { const sl = at[i]; if (sl) faces.push([c.x + sl[0], c.y + sl[1], Math.max(sz * TIER_PX[p.tier], dotPx(p)) / 2]); });
          faces.sort((a, b) => b[1] - a[1]);
          let cx = faces.length ? faces[0][0] : c.x, cy = faces.length ? faces[0][1] + faces[0][2] + nameH + 14 : c.y + low + 14;
          const near: [number, number][] = [];
          for (const [x, y, r] of faces) near.push([x, y + r + nameH + 14]);
          for (const [x, y, r] of faces) near.push([x - r - 38, y], [x + r + 38, y]);
          for (const [x, y] of near) if (pill(x, y)) { cx = x; cy = y; break; }
          occ.push([cx - 22, cy, 10], [cx, cy, 10], [cx + 22, cy, 10]);
          b.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) translate(-50%, -50%)`;
        } else {
          b.dataset.last = c.members[Math.min(n, shown) - 1].id;
          b.textContent = `+${n - STACK}`;
          b.title = `${n} people here: show them`;
          b.style.transform = `translate3d(${(c.x + (STACK - 1) * sz * STACK_STEP + sz * TIER_PX[c.members[Math.min(n, STACK) - 1].tier] * 0.5 + 3).toFixed(1)}px, ${(c.y - 10).toFixed(1)}px, 0)`;
        }
        // the chip waits for its faces: none before the stack has landed
        const landed = c.head.born < 0 || dotClock() > c.head.born + 0.5;
        b.style.opacity = landed ? String(Math.min(1, c.head.da)) : '0';
        b.style.pointerEvents = 'auto';
      }
    }
    for (const id of fanEase.keys()) if (!stacks.some((c) => c.head.id === id)) fanEase.delete(id);
    if (settling) stir();
    for (let i = chips; i < chipPool.length; i++) { chipPool[i].style.opacity = '0'; chipPool[i].style.pointerEvents = 'none'; }
  }
  /** leaders from each fanned face to the group's place (under the faces, fading in with the fan) */
  function fanLeaders() {
    let d = '';
    if (dotsOn()) for (const f of fans) {
      if (f.fe < 0.2) continue;
      for (const id of f.ids) {
        const p = sprites.get(id);
        if (!p || !p.onScreen || p.so < 0.4) continue;
        const dx = p.sx - f.ax, dy = p.sy - f.ay, L = Math.hypot(dx, dy), r = dotPx(p) / 2;
        if (L < r + 4) continue;
        d += `M${f.ax.toFixed(1)} ${f.ay.toFixed(1)}L${(p.sx - (dx / L) * r).toFixed(1)} ${(p.sy - (dy / L) * r).toFixed(1)}`;
      }
    }
    if (fanPath.getAttribute('d') !== d) fanPath.setAttribute('d', d);
    const a = fans.reduce((m, f) => Math.max(m, f.fe), 0);
    fanPath.style.opacity = String(Math.min(1, Math.max(0, (a - 0.2) / 0.5)));
  }
  /** the answer's people get their names under their faces; so does everyone in a fan with room for it */
  function nameFaces() {
    let n = 0;
    const hl = rooms().highlight;
    const taken: [number, number, number, number][] = [];
    // you are always marked: "You" under your own face
    const mine = me();
    if (dotsOn() && mine && mine.onScreen && mine.so > 0.5) {
      const y = mine.sy + dotPx(mine) / 2 + 5, r = dotPx(mine) / 2;
      taken.push([mine.sx - 20, y, 40, 19], [mine.sx - r, mine.sy - r, r * 2, r * 2]);
      const el = nameFor(n++);
      if (el.textContent !== 'You') el.textContent = 'You';
      // you are the hero: a small orange pill under your face
      Object.assign(el.style, { color: '#fff', background: '#d4552a', padding: '1px 8px', borderRadius: '999px', textShadow: 'none', boxShadow: '0 1px 4px rgba(120,40,10,0.25)' });
      el.style.transform = `translate3d(${mine.sx.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, 0)`;
      el.style.opacity = '1';
    }
    if (dotsOn() && hl) {
      const g = rooms().graph;
      const named = new Set<string>();
      for (const node of hl.nodes) {
        if (node.kind !== 'person' || n >= 10 || named.has(node.id) || chipped.has(node.id)) continue;
        named.add(node.id);
        const p = sprites.get(node.id);
        if (!p || !p.onScreen || p.so < 0.5 || p.da < 0.5) continue;
        const name = g?.people[node.id]?.name ?? '';
        if (!name) continue;
        const w = name.length * 6.6 + 4;
        const hits = (r: number[]) => taken.some((t) => r[0] < t[0] + t[2] && t[0] < r[0] + r[2] && r[1] < t[1] + t[3] && t[1] < r[1] + r[3]);
        // under the face, else above it
        let y = p.sy + dotPx(p) / 2 + 4;
        let r: [number, number, number, number] = [p.sx - w / 2, y, w, 15];
        if (hits(r)) { y = p.sy - dotPx(p) / 2 - 19; r = [p.sx - w / 2, y, w, 15]; }
        if (hits(r) || y < 2 || y + 15 > H - 2) continue;
        taken.push(r);
        if (node.id === mine?.id) continue;
        const el = nameFor(n++);
        if (el.textContent !== name) el.textContent = name;
        Object.assign(el.style, { color: '#26262c', background: 'none', padding: '0', borderRadius: '0', textShadow: '0 0 4px #fff, 0 0 2px #fff, 0 0 1px #fff', boxShadow: 'none' });
        el.style.transform = `translate3d(${p.sx.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, 0)`;
        el.style.opacity = '1';
      }
    }
    if (dotsOn()) {
      const g = rooms().graph;
      // the fans' faces first, so no name lands on one
      for (const f of fans) if (f.ne >= 0.8) for (const id of f.ids) { const p = sprites.get(id); if (p?.onScreen) { const r = dotPx(p) / 2; taken.push([p.sx - r, p.sy - r, r * 2, r * 2]); } }
      for (const f of fans) {
        if (f.ne < 0.8) continue;
        for (const id of f.ids) {
          const p = sprites.get(id);
          if (!p || !p.onScreen || p.so < 0.5 || chipped.has(id) || id === mine?.id) continue;
          const full = g?.people[p.of ?? id]?.name ?? '';
          const name = full.split(/\s+/)[0];
          if (!name) continue;
          const w = name.length * 6.6 + 4, y = p.sy + dotPx(p) / 2 + 3;
          const r: [number, number, number, number] = [p.sx - w / 2, y, w, 15];
          if (taken.some((t) => r[0] < t[0] + t[2] && t[0] < r[0] + r[2] && r[1] < t[1] + t[3] && t[1] < r[1] + r[3]) || y + 15 > H - 2) continue;
          taken.push(r);
          const el = nameFor(n++);
          if (el.textContent !== name) el.textContent = name;
          el.title = full;
          Object.assign(el.style, { color: '#26262c', background: 'none', padding: '0', borderRadius: '0', textShadow: '0 0 4px #fff, 0 0 2px #fff, 0 0 1px #fff', boxShadow: 'none', font: '600 11px Inter, system-ui, sans-serif' });
          el.style.transform = `translate3d(${p.sx.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, 0)`;
          el.style.opacity = String(Math.min(1, (f.ne - 0.8) / 0.15) * Math.min(1, p.so));
        }
      }
    }
    for (let i = n; i < namePool.length; i++) namePool[i].style.opacity = '0';
  }
  let lastStack = 0;
  function writeDots() {
    dotList.length = 0;
    if (dotsOn()) {
      const now = performance.now();
      stackPeople(lastStack ? Math.min(0.1, (now - lastStack) / 1000) : 1);
      lastStack = now;
      let i = 0;
      for (const p of list) {
        // a stepped-back face stays nearly opaque (a faded face over the map reads as a grey blob):
        // it greys and shrinks instead; only a face leaving the map fades out
        const dim = p.tda > 0.05 ? Math.min(1, Math.max(0, (1 - p.da) / 0.7)) : 0;
        // an older appearance (a ghost) is a fainter face; a face just arrived fades in as it grows
        const a = (p.tda > 0.05 ? Math.min(1, p.da / p.tda) : p.da) * p.so * (1 - 0.12 * dim) * popE(p) * (p.of ? 0.5 : 1);
        if (a < 0.003 || p.hidden || chipped.has(p.id)) continue;
        const d = dotPool[i] ?? (dotPool[i] = { x: 0, y: 0, z: 0, size: 0, tile: 0, a: 0, tier: 0, rank: 0, emph: 0, born: -1, bx: 0, by: 0, bz: 0 });
        i++;
        faceAt(p, stackV, p.lift);
        d.x = stackV.x; d.y = stackV.y; d.z = stackV.z; d.size = dotPx(p);
        d.tile = p.tile; d.a = a; d.dim = dim; d.tier = p.tier; d.rank = p.rank;
        d.pass = p.pass ?? 0;
        d.emph = Math.max(p.em, p.lift); d.born = p.born; d.bx = p.bx; d.by = p.by; d.bz = p.bz;
        dotList.push(d);
      }
    } else for (const b of chipPool) { b.style.opacity = '0'; b.style.pointerEvents = 'none'; }
    dots.write(dotList, camera);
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
    for (let i = 0; i < 200; i++) net.tick(); // settle first, so the frame fits where people will be
    const wasOn = netOn;
    netOn = true;
    if (!wasOn) { netWall = performance.now(); frameNetwork(); }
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
  /** Fit the whole graph, top-down enough to read the clusters. */
  const NET_INS = { l: 72, t: 212, r: 72, b: 140 };
  let netWall = 0, netFitAt = 0;
  function netPoints() {
    const pts: THREE.Vector3[] = [new THREE.Vector3(0, NET_Y, 0)];
    for (const id of sprites.keys()) { const np = net.pos(id); if (np) pts.push(new THREE.Vector3(np.x, NET_Y, np.z)); }
    return pts;
  }
  /** the groups keep settling after the first fit: true while every face is inside the free area */
  function netInFrame() {
    camera.updateMatrixWorld();
    for (const p of netPoints()) {
      pv.copy(p).project(camera);
      const x = ((pv.x + 1) / 2) * W, y = ((1 - pv.y) / 2) * H;
      if (pv.z > 1 || x < NET_INS.l - 30 || x > W - NET_INS.r + 30 || y < NET_INS.t - 40 || y > H - NET_INS.b + 30) return false;
    }
    return true;
  }
  function frameNetwork() {
    netFitAt = performance.now();
    camNote('frame network');
    const pts = netPoints();
    // group hulls reach ~40 px past their faces and carry a label above: clear the top bar, pills and ask bar
    fit(pts, NET_INS, { heading: HOME_HEADING, tilt: 0.42, k: 4, minD: 600, maxD: 6800 });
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

  /**
   * Each room gets breathing space: a new pillar that would stand within ROOM metres of one already
   * standing walks round the user at the same distance (then a ring further out) to the first clear,
   * dry spot. Existing pillars never move.
   */
  const ROOM = 300; // a first guess; the screen-space relaxation in relayout does the rest
  function roomFor(spot: Spot): Spot {
    const taken = [...markers.values()].filter((m) => m.kind === 'event').map((m) => m.spot);
    const clear = (x: number, z: number) => !wet(x, z) && taken.every((t) => Math.hypot(t.x - x, t.z - z) >= ROOM);
    if (clear(spot.x, spot.z)) return spot;
    const r0 = Math.max(160, Math.hypot(spot.x, spot.z)), a0 = Math.atan2(spot.z, spot.x);
    for (let ring = 0; ring < 6; ring++) {
      const r = r0 + ring * ROOM * 0.8;
      const step = ROOM / r;
      for (let k = 1; k < 40; k++) {
        const a = a0 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * step * 0.5;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        if (clear(x, z)) return { ...spot, x, z };
      }
    }
    return spot;
  }

  /* ---------- layout from the store ---------- */
  type Seat = { home: string | null; k: number; shown: boolean };
  /** two full hexagonal rings (6 + 12): neat, and the badge carries the rest */
  const FACES = 18;
  /** per room: people standing there, and how many wait behind the badge */
  const crowdOf = new Map<string, { n: number; hidden: number }>();
  const badges = new Map<string, HTMLButtonElement>();
  let wasClose = false;
  /** where each room first stood, and the rooms settled after ready */
  const anchorOf = new Map<string, { x: number; z: number }>();
  const settled = new Set<string>();
  let seatOf = new Map<string, Seat>();
  let nextSeat = new Map<string | null, number>();
  /** ghosts (older appearances) keep their seat once the world is ready; at most this many per person and in all */
  const ghostSeat = new Map<string, number>();
  const GHOSTS_PER = 4, GHOSTS_MAX = 400;
  const arcOf = new Map<string, number>();
  let arcNext = 0;
  let dragging: NodeRef | null = null;
  let layoutDirty = true;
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

  /** a room's real distance from the origin (m): far rooms stand pulled in, labelled with the real figure */
  const distOf = new Map<string, number>();
  let distFor: LatLng | null = null;
  function realDist(m: Marker): number {
    if (distFor !== origin) { distOf.clear(); distFor = origin; }
    let d = distOf.get(m.id);
    if (d == null) {
      const g = rooms().graph;
      const e = g?.events[m.id], pl = e?.placeId ? g?.places[e.placeId] : g?.places[m.id];
      const ll = e && e.lat != null && e.lng != null ? { lat: e.lat, lng: e.lng } : pl ? { lat: pl.lat, lng: pl.lng } : null;
      d = ll ? distanceM(origin, ll) : Math.hypot(m.spot.x, m.spot.z);
      distOf.set(m.id, d);
    }
    return d;
  }
  function posOf(n: NodeRef): THREE.Vector3 | null {
    if (n.kind === 'person') {
      const p = sprites.get(n.id);
      if (!p) return null;
      // on the city map a tie ends on the face as drawn (its stack offset included)
      if (dotsOn()) return p.da > 0.05 ? faceAt(p, new THREE.Vector3()) : null;
      return p.s > 0.05 ? new THREE.Vector3(p.x, p.y, p.z) : null;
    }
    const m = markers.get(n.id);
    if (!m) return null;
    return new THREE.Vector3(m.spot.x, m.kind === 'event' ? Math.max(8, m.height * m.rise * 0.55) : 34, m.spot.z);
  }

  /** a person's tie end on the city map, at the top face of their stack: ties into one stack draw once */
  function stackPos(n: NodeRef): THREE.Vector3 | null {
    const p = n.kind === 'person' ? sprites.get(n.id) : null;
    // in a fan each face has its own ties; in a stack they are drawn once, from its top face
    if (p && (fanK.get(p.id) ?? 0) > 0.35) return posOf(n);
    const h = p && dotsOn() && p.head ? sprites.get(p.head) : null;
    return h && h.da > 0.05 ? faceAt(h, new THREE.Vector3()) : posOf(n);
  }

  /** a face's ring radius on screen (px), for ties that stop at the ring */
  function faceR(n: NodeRef, head = false): number {
    let p = n.kind === 'person' ? sprites.get(n.id) : undefined;
    if (p && head && p.head && dotsOn()) p = sprites.get(p.head) ?? p;
    if (!p) return 8;
    return dotsOn() ? (dotPx(p) / 2) * 1.2 + 2 : (PORTRAIT_PX / 2) * (1 + p.lift * 0.35) + 3;
  }

  function relayout() {
    layoutDirty = false;
    const s = rooms();
    const g = s.graph, ix = s.index;
    if (!g || !ix) return;
    const now = clock.now;
    const cursor = s.timeCursor ?? Infinity;
    const known = knows(g, ix);
    // one hop: someone a person you know has a tie with
    const hop = new Set<string>();
    /** one hop: the tie that leads to them (from someone you know), for the default lineage lines */
    const hopVia = new Map<string, Edge>();
    for (const e of g.edges) {
      if (e.src.kind !== 'person' || e.dst.kind !== 'person') continue;
      if (e.src.id === g.meId || e.dst.id === g.meId) continue;
      const far = known.has(e.src.id) && !known.has(e.dst.id) ? e.dst.id : known.has(e.dst.id) && !known.has(e.src.id) ? e.src.id : null;
      if (!far) continue;
      hop.add(far);
      const was = hopVia.get(far);
      // the strongest way in wins: a teammate over a shared event
      if (!was || (e.kind === 'teammate' && was.kind !== 'teammate')) hopVia.set(far, e);
    }
    const { spots, homeless } = eventSpots(origin, g, wet);
    // venue-less events take the next dry slot on the arc and keep it
    for (const id of homeless) {
      if (arcOf.has(id)) continue;
      let k = arcNext;
      while (k < arcNext + 40 && wet(arcSlot(k, UP).x, arcSlot(k, UP).z)) k++;
      arcOf.set(id, k);
      arcNext = k + 1;
    }
    const spotOf = (id: string): Spot | undefined => markers.get(id)?.spot ?? spots.get(id) ?? (arcOf.has(id) ? { ...arcSlot(arcOf.get(id)!, UP), far: null } : undefined);
    // the default view is my own rooms; everything else shows when it is asked about
    const mineSet = ix.attended.get(g.meId) ?? new Set<string>();
    const isMine = (ev: string) => mineSet.size === 0 || mineSet.has(ev);
    // places on my map: where my rooms were held, and where I have a tie of my own
    const myPlaces = new Set<string>();
    for (const ev of mineSet) { const pl = g.events[ev]?.placeId; if (pl) myPlaces.add(pl); }
    for (const e of g.edges) if (e.dst.kind === 'place' && e.src.id === g.meId) myPlaces.add(e.dst.id);
    if (mineSet.size === 0) for (const id of Object.keys(g.places)) myPlaces.add(id);

    // selection context
    const focus = new Set<string>();
    let sel: NodeRef | null = s.selected;
    if (sel) {
      focus.add(sel.id);
      for (const e of connectionsOf(g, sel)) focus.add(otherEnd(e, sel).id);
    }
    const hl = s.highlight;
    if (hl) for (const n of hl.nodes) focus.add(n.id);
    // the person page: that person, you, and the people they built with stand forward
    const pf = personFocus && g.people[personFocus.id] ? personFocus : null;
    const pfRef: NodeRef | null = pf ? { kind: 'person', id: pf.id } : null;
    const pfEdges = pfRef ? connectionsOf(g, pfRef).filter((e) => otherEnd(e, pfRef).kind === 'person') : [];
    if (pfRef) { focus.add(pfRef.id); focus.add(g.meId); for (const e of pfEdges) focus.add(otherEnd(e, pfRef).id); }
    // an answer about nodes this map does not hold (say a sample pass) must not grey out the whole map
    const hlHere = !!hl && hl.nodes.some((n) => n.id === g.meId || !!g.people[n.id] || !!g.events[n.id] || !!g.places[n.id]);
    const dimming = !!sel || hlHere || !!pfRef;

    // events and places
    const upcomingCut = Date.now();
    for (const e of Object.values(g.events)) {
      const spot = spotOf(e.id);
      if (!spot || !s.revealed.has(e.id)) continue;
      let m = markers.get(e.id);
      const t = eventTime(g, e.id);
      if (!m) {
        const sub = [fmtDate(e.startsAt), spot.far ? `${Math.round(spot.far / 1000)} km away` : null].filter(Boolean).join(' · ');
        m = makeMarker('event', e.id, roomFor(spot), t > upcomingCut, e.name, sub);
        m.revealedAt = s.revealed.get(e.id) ?? now;
        markers.set(e.id, m);
      }
      const n = ix.attendees.get(e.id)?.size ?? 0;
      m.height = 110 + Math.min(220, n * 10);
      m.beacon = cityView && !netOn && !!hl?.nodes.some((x) => x.id === e.id);
      if (m.beacon) m.height = 1100;
      m.tr = 1;
      const after = Number.isFinite(t) && t > cursor;
      m.ta = !isMine(e.id) && !focus.has(e.id) ? 0 : after ? 0.12 : dimming && !focus.has(e.id) ? 0.22 : 1;
    }
    for (const p of Object.values(g.places)) {
      if (!s.revealed.has(p.id) || !isVenue(p.kind)) continue;
      let m = markers.get(p.id);
      if (!m) {
        m = makeMarker('place', p.id, dry(placeLatLng(origin, p), wet), false, p.name, p.kind);
        markers.set(p.id, m);
      }
      m.tr = 1;
      m.ta = !myPlaces.has(p.id) && !focus.has(p.id) ? 0 : dimming && !focus.has(p.id) ? 0.22 : 1;
    }

    // People stand round the event they most recently shared with me. After the world is ready each
    // keeps the seat it was given: late arrivals take the next free seat and nothing already placed
    // moves. Someone with no room of mine joins a teammate's cluster, or waits until asked about.
    const frozen = s.phase === 'ready' && s.timeCursor == null;
    const seats = new Map<string, Seat>();
    const fresh: string[] = [];
    for (const id of Object.keys(g.people)) {
      if (id === g.meId || !s.revealed.has(id)) continue;
      const old = frozen ? seatOf.get(id) : undefined;
      if (old && (old.home == null || markers.has(old.home))) seats.set(id, old);
      else fresh.push(id);
    }
    const shownHome = (h: string | null) => !!h && markers.has(h) && isMine(h);
    const teamHome = (id: string) => {
      for (const t of ix.mates.get(id)?.keys() ?? []) {
        const h = seatOf.get(t)?.home ?? homeEvent(g, ix, t, cursor);
        if (shownHome(h)) return h;
      }
      return null;
    };
    const order = (a: string, b: string) => Number(known.has(b)) - Number(known.has(a)) || a.localeCompare(b);
    const want = new Map<string | null, { id: string; shown: boolean }[]>();
    for (const id of fresh) {
      const h = homeEvent(g, ix, id, cursor);
      let home = h && markers.has(h) ? h : null;
      let shown = shownHome(home);
      if (!shown) { const t = teamHome(id); if (t) { home = t; shown = true; } }
      (want.get(home) ?? want.set(home, []).get(home)!).push({ id, shown });
    }
    for (const [home, list] of want) {
      list.sort((a, b) => Number(b.shown) - Number(a.shown) || order(a.id, b.id));
      let k = frozen ? (nextSeat.get(home) ?? 0) : 0;
      for (const it of list) seats.set(it.id, { home, k: k++, shown: it.shown });
      if (frozen) nextSeat.set(home, k);
    }
    if (!frozen && s.timeCursor == null) {
      seatOf = seats;
      nextSeat = new Map();
      for (const st of seats.values()) nextSeat.set(st.home, Math.max(nextSeat.get(st.home) ?? 0, st.k + 1));
    } else if (frozen) for (const [id, st] of seats) seatOf.set(id, st);

    // each room shows its first FACES people (known first); the rest wait behind a "+N" badge until
    // the room is opened, asked about, or the camera comes close
    crowdOf.clear();
    const close = rig.current().distance < 950;
    // Screen-space breathing room: each visible room is a disc sized by the faces it shows (ring
    // spacing follows the zoom, so this is a pixel gap). Overlapping discs push apart, pillar and
    // all; after ready the rooms already settled stay put and only newcomers make way.
    if (!netOn) {
      const count = new Map<string, number>();
      for (const st of seats.values()) if (st.home && st.shown) count.set(st.home, (count.get(st.home) ?? 0) + 1);
      const rings = (n: number) => { let r = 0; while (3 * r * (r + 1) < n) r++; return r; };
      const discs: { id: string; x: number; z: number; r: number; fixed: boolean; ax: number; az: number }[] = [];
      // sized at the home zoom's ring spacing, not the live one: sizing by the live zoom feeds back
      // through the framing (rooms spread, the camera pulls out, rings grow, rooms spread again)
      const REF = 52;
      for (const [ev, n] of count) {
        const m = markers.get(ev);
        if (!m || m.ta < 0.5) continue;
        const shownN = Math.min(n, FACES); // zooming or opening a room never moves the others
        const anchor = anchorOf.get(ev) ?? { x: m.spot.x, z: m.spot.z };
        anchorOf.set(ev, anchor);
        discs.push({ id: ev, x: m.spot.x, z: m.spot.z, r: (rings(shownN) + 0.7) * REF, fixed: frozen && settled.has(ev), ax: anchor.x, az: anchor.z });
      }
      discs.push({ id: '', x: 0, z: 0, r: REF * 1.3, fixed: true, ax: 0, az: 0 }); // you
      const gap = REF * 1.1;
      // the tilted home camera squashes depth to about 0.62 on screen (and each room's name sits above
      // it), so rooms behind one another need more ground between them than rooms side by side
      const SQ = 0.62;
      for (let it = 0; it < 80; it++) {
        let moved = false;
        // a gentle pull home keeps each room near its true place (before the push, so the push wins)
        for (const d of discs) if (!d.fixed) { d.x += (d.ax - d.x) * 0.02; d.z += (d.az - d.z) * 0.02; }
        for (let i = 0; i < discs.length; i++) for (let j = i + 1; j < discs.length; j++) {
          const a = discs[i], b = discs[j];
          if (a.fixed && b.fixed) continue;
          let dx = b.x - a.x, dz = (b.z - a.z) * SQ;
          let d = Math.hypot(dx, dz);
          const want = a.r + b.r + gap;
          if (d >= want) continue;
          if (d < 1e-3) { dx = 1; dz = 0.3; d = Math.hypot(dx, dz); }
          const push = want - d, ux = dx / d, uz = dz / d / SQ;
          const wa = a.fixed ? 0 : b.fixed ? 1 : 0.5, wb = 1 - wa;
          a.x -= ux * push * wa; a.z -= uz * push * wa;
          b.x += ux * push * wb; b.z += uz * push * wb;
          moved = true;
        }
        if (!moved && it > 4) break;
      }
      for (const d of discs) {
        if (!d.id) continue;
        const m = markers.get(d.id)!;
        if (Math.abs(m.spot.x - d.x) > 0.5 || Math.abs(m.spot.z - d.z) > 0.5) m.spot = { ...m.spot, x: d.x, z: d.z };
        if (frozen) settled.add(d.id);
      }
    }
    for (const [id, st] of seats) {
      const base = st.home ? markers.get(st.home)!.spot : { x: 0, z: 0 };
      const capped = !!st.home && st.k >= FACES && !close && !focus.has(st.home) && !focus.has(id);
      if (st.home && st.shown) { const c = crowdOf.get(st.home) ?? { n: 0, hidden: 0 }; c.n++; if (capped) c.hidden++; crowdOf.set(st.home, c); }
      const [dx, dz] = st.home ? ringSlot(st.k, spacing, (st.home.length * 1.7) % Math.PI) : ringSlot(st.k + 6, spacing, 0.3);
      const x = base.x + dx, z = base.z + dz;
      const P = g.people[id];
      // after ready, newcomers fade in where they will stay instead of flying in
      // while the world builds, faces stream out of you into their room; after ready they fade in in place
      // a new face appears where it will stand, with a short scale and fade (no flight, no ripple)
      const fresh = !sprites.has(id);
      const p = spriteFor(id, P.name, P.photoUrl, x, z);
      if (fresh) { p.y = PERSON_Y; p.pop = 0; }
      p.tx = x; p.tz = z; p.ty = PERSON_Y;
      p.ts = 1;
      const firstT = Math.min(...[...(ix.attended.get(id) ?? [])].map((e) => eventTime(g, e)).filter(Number.isFinite), Infinity);
      const before = !Number.isFinite(cursor) || firstT <= cursor;
      // in the city view faces would be a few pixels apart: only the ones an answer or a card names stand
      p.ta = ((!st.shown || capped) || cityView) && !focus.has(id) ? 0 : !before ? 0.1 : dimming && !focus.has(id) ? 0.22 : 1;
      p.ring = (sel && sel.kind === 'person' && sel.id === id) || hl?.nodes.some((n) => n.id === id) ? 2 : known.has(id) ? 1 : 0;
      // the dot: everyone in your world on the map, whatever the zoom; an answer or a selection pulls
      // its people forward and dims the rest without hiding them
      p.tier = known.has(id) ? 2 : hop.has(id) ? 1 : 0;
      p.tda = !before ? 0.18 : dimming && !focus.has(id) ? 0.3 : 1;
      p.tem = dimming && focus.has(id) ? 1 : 0;
      // the pop-in is the arrival: the slower alpha ease must not stack on it
      if (fresh) p.da = p.tda;
    }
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
      p.tier = 3; p.tda = dimming && !focus.has(M.id) ? 0.6 : 1; p.tem = 0;
      if (p.born === -1) p.born = -2;
    }
    // people that left the graph (hidden) fade away
    for (const [id, p] of sprites) if (!g.people[id]) { p.ta = 0; p.ts = 0; p.tda = 0; }

    // Ghosts: a person linked to several events or places (real attended, hosted, works-at edges that
    // have a position) also stands, fainter, at each of the others, but only when the camera is close,
    // so the city stays clear. Their main face is the one above. The last few, newest first.
    if (!frozen) ghostSeat.clear();
    const ghostNext = new Map<string, number>();
    let ghosts = 0;
    if (cityView && !netOn && close) {
      const eix = indexOutEdges(g);
      for (const [id, st] of seats) {
        const P = g.people[id], main = sprites.get(id);
        if (!P || !main || main.tda < 0.9 || ghosts >= GHOSTS_MAX) continue;
        let n = 0;
        for (const a of appearancesOf(g, id, eix)) {
          const m = markers.get(a.ref.id);
          if (a.ref.id === st.home || !m || m.ta < 0.5 || !s.revealed.has(a.ref.id) || (cursor !== Infinity && a.t > cursor)) continue;
          if (++n > GHOSTS_PER) break;
          const key = `${id}~${a.ref.id}`;
          let k = frozen ? ghostSeat.get(key) : undefined;
          if (k == null) {
            k = frozen ? (nextSeat.get(a.ref.id) ?? 0) : (nextSeat.get(a.ref.id) ?? 0) + (ghostNext.get(a.ref.id) ?? 0);
            if (frozen) { nextSeat.set(a.ref.id, k + 1); ghostSeat.set(key, k); }
            else ghostNext.set(a.ref.id, (ghostNext.get(a.ref.id) ?? 0) + 1);
          }
          const [dx, dz] = ringSlot(k, spacing, (a.ref.id.length * 1.7) % Math.PI);
          const fresh = !sprites.has(key);
          const gp = spriteFor(key, P.name, P.photoUrl, m.spot.x + dx, m.spot.z + dz);
          gp.of = id;
          if (fresh) { gp.y = PERSON_Y; gp.pop = 0; }
          gp.tx = m.spot.x + dx; gp.tz = m.spot.z + dz; gp.ty = PERSON_Y; gp.ts = 1;
          gp.ta = 0; gp.tier = main.tier; gp.ring = 0; gp.tda = main.tda; gp.tem = 0;
          if (fresh) gp.da = 0;
          ghosts++;
        }
      }
    }
    // a ghost that is no longer wanted has faded (tda 0 above): drop it once it is gone
    for (const [key, p] of sprites) if (p.of && p.tda === 0 && p.da < 0.004) sprites.delete(key);

    // arcs
    const specs: ArcSpec[] = [];
    if (sel) {
      for (const e of connectionsOf(g, sel)) {
        const o = otherEnd(e, sel);
        specs.push({
          key: `${refKey(sel)}>${refKey(o)}:${e.kind}`,
          from: () => posOf(sel!), to: () => posOf(o), ends: [sel!, o],
          strength: e.kind === 'teammate' || e.kind === 'works_at' || e.kind === 'role_at' ? 'strong' : 'weak',
          evidence: e.evidence, sourceUrl: e.sourceUrl,
        });
      }
    }
    if (pfRef && pf) {
      // ties to you (direct, else through the people you both know) in one colour, the rest in another
      const me: NodeRef = { kind: 'person', id: g.meId };
      const toMe = pfEdges.filter((e) => otherEnd(e, pfRef).id === g.meId);
      const mutual = toMe.length ? [] : pfEdges.map((e) => otherEnd(e, pfRef)).filter((o) => connectionsOf(g, o).some((e) => otherEnd(e, o).id === g.meId)).slice(0, 3);
      const viaMe = new Set(mutual.map((o) => o.id));
      const tie = (a: NodeRef, b: NodeRef, tone: 'accent' | 'grey', e: { evidence: string; sourceUrl: string; kind: string }) =>
        specs.push({ key: `pf:${a.id}>${b.id}:${tone}`, from: () => posOf(a), to: () => posOf(b), ends: [a, b], tone, strength: tone === 'accent' ? 'confirmed' : 'weak', evidence: e.evidence, sourceUrl: e.sourceUrl });
      const toneOf = (t: 'orange' | 'grey') => (t === 'orange' ? 'accent' : 'grey') as 'accent' | 'grey';
      for (const e of toMe.slice(0, 1)) tie(pfRef, me, toneOf(pf.toViewer), e);
      for (const o of mutual) {
        const a = pfEdges.find((e) => otherEnd(e, pfRef).id === o.id)!, b = connectionsOf(g, o).find((e) => otherEnd(e, o).id === g.meId)!;
        tie(pfRef, o, toneOf(pf.toViewer), a); tie(o, me, toneOf(pf.toViewer), b);
      }
      const seenO = new Set<string>();
      for (const e of pfEdges) {
        const o = otherEnd(e, pfRef);
        if (o.id === g.meId || viaMe.has(o.id) || seenO.has(o.id) || seenO.size >= 30) continue;
        seenO.add(o.id);
        tie(pfRef, o, toneOf(pf.others), e);
      }
    }
    if (hl) {
      hl.edges.forEach((e) => specs.push({ key: `hl:${refKey(e.src)}>${refKey(e.dst)}:${e.confirmed ? 'c' : e.kind === 'role_at' ? 'd' : 'p'}`, from: () => posOf(e.src), to: () => posOf(e.dst), ends: [e.src, e.dst], strength: e.confirmed ? 'confirmed' : e.kind === 'role_at' ? 'dashed' : 'path', evidence: e.evidence, sourceUrl: e.sourceUrl }));
    }
    // Nothing asked: your lineage. You to the people you know (orange), and each of them on to the
    // people they lead to (one hop, lighter and thinner), so who leads to whom reads from the default
    // camera. An answer, a selection or a person page takes over; closing it comes back here.
    // (the network view draws the same lineage, flat, over its rooms)
    if (!sel && !hlHere && !pfRef && (s.phase !== 'building' || netOn) && M) {
      const meRef: NodeRef = { kind: 'person', id: g.meId };
      const mates = ix.mates.get(g.meId);
      const shown = (id: string) => s.revealed.has(id) && !!g.people[id];
      // people you built with first, then people you shared a room with, most recent rooms first
      const knownList = [...known].filter(shown).sort((a, b) => Number(!!mates?.has(b)) - Number(!!mates?.has(a)) || a.localeCompare(b));
      const direct = new Map<string, Edge>();
      for (const e of connectionsOf(g, meRef)) { const o = otherEnd(e, meRef); if (o.kind === 'person' && (!direct.has(o.id) || e.kind === 'teammate')) direct.set(o.id, e); }
      let nk = 0;
      for (const id of knownList) {
        if (nk >= (netOn ? 40 : 60)) break;
        const o: NodeRef = { kind: 'person', id };
        const e = direct.get(id);
        const ev = e ? null : [...(ix.attended.get(id) ?? [])].find((x) => mineSet.has(x));
        const evidence = e?.evidence ?? (ev && g.events[ev] ? `You were both at ${g.events[ev].name}` : 'Someone you know');
        // the map opens on a few ties (the strongest first): the rest come in when their face is hovered
        specs.push({ key: `ln:${id}`, from: () => stackPos(meRef), to: () => stackPos(o), ends: [meRef, o], tone: mates?.has(id) ? 'accent' : 'soft', arch: netOn ? 'flat' : 'low', merge: true, trimEnds: () => [faceR(meRef, true), faceR(o, true)], strength: 'weak', evidence, sourceUrl: e?.sourceUrl ?? '', quiet: !netOn && nk >= DEFAULT_TIES });
        nk++;
      }
      let nh = 0;
      for (const [id, e] of hopVia) {
        if (nh >= 90) break;
        if (!shown(id)) continue;
        const a: NodeRef = known.has(e.src.id) ? e.src : e.dst, b: NodeRef = { kind: 'person', id };
        if (!shown(a.id)) continue;
        specs.push({ key: `lh:${id}`, from: () => stackPos(a), to: () => stackPos(b), ends: [a, b], tone: 'grey', arch: 'flat', merge: true, trimEnds: () => [faceR(a, true), faceR(b, true)], strength: 'net', evidence: e.evidence, sourceUrl: e.sourceUrl, quiet: !netOn });
        nh++;
      }
    }
    // StreetPass: you to each person you crossed paths with, in ink (not the lineage's orange), and a
    // matching ring on their face. Shown with the lineage; an answer or a person page takes over.
    const PASS_N = { brief: 1, talked: 2, 'hung out': 3 } as const;
    for (const p of sprites.values()) p.pass = 0;
    if (passTies && !sel && !hlHere && !pfRef && M) {
      const meRef: NodeRef = { kind: 'person', id: g.meId };
      for (const [id, t] of passTies) {
        // a person not on the map (a sample pass is not in the graph) is skipped
        const sp = sprites.get(id);
        if (id === g.meId || !g.people[id] || !sp) continue;
        sp.pass = PASS_N[t.strength] ?? 1;
        const o: NodeRef = { kind: 'person', id };
        const ev = t.eventId ? g.events[t.eventId]?.name : null;
        const how = t.strength === 'hung out' ? 'Hung out with' : t.strength === 'talked' ? 'Talked with' : 'Crossed paths with';
        specs.push({ key: `sp:${id}:${t.strength}`, from: () => posOf(meRef), to: () => posOf(o), ends: [meRef, o], tone: 'ink', pass: t.strength, arch: netOn ? 'flat' : 'low', trimEnds: () => [faceR(meRef) + 2, faceR(o) + 2], strength: 'net', evidence: `${how} ${g.people[id].name}${ev ? ` at ${ev}` : ''} (StreetPass)`, sourceUrl: '' });
      }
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
        specs.push({ key: `n:${k}`, from: () => posOf(e.src), to: () => posOf(e.dst), trimEnds: () => [faceR(e.src), faceR(e.dst)], strength: 'net', evidence: e.evidence, sourceUrl: e.sourceUrl });
      }
    }
    if (s.phase === 'building' && !netOn && !sel && !hl) {
      const me: NodeRef = { kind: 'person', id: g.meId };
      for (const e of g.edges) {
        if (specs.length >= 48) break;
        const mine = e.src.id === g.meId ? e.dst : e.dst.id === g.meId ? e.src : null;
        if (!mine || !s.revealed.has(mine.id) || !(e.kind === 'attended' || e.kind === 'teammate')) continue;
        specs.push({ key: `b:${refKey(mine)}`, from: () => posOf(me), to: () => posOf(mine), ends: [me, mine], strength: e.kind === 'teammate' ? 'strong' : 'weak', evidence: e.evidence, sourceUrl: e.sourceUrl });
      }
      // then the web: teammates link up as both faces land in their rooms
      const seen = new Set<string>();
      let web = 0;
      for (const e of g.edges) {
        if (web >= 70) break;
        if (e.kind !== 'teammate' || e.src.id === g.meId || e.dst.id === g.meId) continue;
        const a = sprites.get(e.src.id), b = sprites.get(e.dst.id);
        if (!a || !b || a.ta < 0.5 || b.ta < 0.5) continue;
        const k = e.src.id < e.dst.id ? e.src.id + e.dst.id : e.dst.id + e.src.id;
        if (seen.has(k)) continue;
        seen.add(k);
        web++;
        specs.push({ key: `w:${k}`, from: () => posOf(e.src), to: () => posOf(e.dst), trimEnds: () => [faceR(e.src), faceR(e.dst)], strength: 'net', evidence: e.evidence, sourceUrl: e.sourceUrl });
      }
    }
    // calm unless something is open: then its ties carry the one flow and the rest are dimmed
    arcs.calm = !dimming;
    // every tie that ends on a face stops at its ring, with a small gap (the ones above that choose their
    // own ends keep them); the mask in arcs.cut keeps any tie from crossing a face on the way
    for (const sp of specs) {
      const [e0, e1] = sp.ends ?? [];
      if (sp.trimEnds || sp.trim || !e0 || !e1) continue;
      sp.trimEnds = () => [e0.kind === 'person' ? faceR(e0) : 0, e1.kind === 'person' ? faceR(e1) : 0];
    }
    arcs.set(specs, now);
    drawnTies = specs;
  }

  /* ---------- store wiring ---------- */
  /** store fields the map does not draw: a live run updates them many times a second */
  const quietKeys = new Set(['agentEvents', 'totals', 'stats']);
  const unsub = useRooms.subscribe((s: RoomsState, prev: RoomsState) => {
    for (const k in s) if (!quietKeys.has(k) && s[k as keyof RoomsState] !== prev[k as keyof RoomsState]) { wake(); break; }
    // the city view keeps the whole GTA in the free area as an answer's column comes and goes
    // (an answer that frames its own nodes wins: refitting the city over it left a route card beside the whole GTA)
    // closing the last answer goes back to the view from before it opened (in the city view)
    if (!!s.answers.length !== !!prev.answers.length) {
      if (s.answers.length) {
        answerOpen = true;
        beforeAnswer = cityView && !netOn ? rig.destination() : null;
        // from the whole-GTA frame, make room for the answer's column (unless the answer frames itself)
        if (beforeAnswer && beforeAnswer.distance > 150000) clock.after(0.05, () => { if (cityView && !netOn && rooms().answers.length && performance.now() - answerFramedAt > 600) frameCity('answer opened: room for its column'); });
      } else clock.after(0.05, () => { if (!rooms().answers.length) { if (cityView && !netOn) answerClosed(); else { answerOpen = false; beforeAnswer = null; } } });
    }
    if (s.graph !== prev.graph || s.revealVersion !== prev.revealVersion || s.selected !== prev.selected || s.timeCursor !== prev.timeCursor || s.highlight !== prev.highlight) layoutDirty = true;
    if (s.graph !== prev.graph || s.timeCursor !== prev.timeCursor || s.origin !== prev.origin) cityDirty = true;
    if (s.origin && s.origin !== prev.origin) {
      origin = s.origin;
      if (distanceM(origin, areaFor ?? STAN_HQ) > 150) loadCity(origin);
      skyline.load(origin);
      cityTiles.load(origin);
      // the street map (and its street names) is laid out round the origin too: one built round the
      // default origin before the session's arrived stood ~1 km off (Front St and Bay St beside Stan)
      if (cityView) gta.load(origin);
    }
    if (s.phase !== prev.phase) onPhase(s.phase, prev.phase);
    if (s.view !== prev.view) (s.view === 'network' ? enterNetwork() : leaveNetwork());
    if (s.filter !== prev.filter) layoutDirty = true;
    if (netOn && s.revealVersion !== prev.revealVersion) enterNetwork();
    // no spark per agent event: a run sends many a second, and the map stays still while it works
    if (s.hovered !== prev.hovered) hoverTag(s.hovered);
    if (s.phase === 'ready' && prev.phase !== 'ready') readyWall = performance.now();
    // while the world builds, keep every marker that has risen in frame
    // (checked in the tick: rooms move as they make room for each other, not only when one appears)
  });
  let lastFrameAt = -10;
  /** an answer is open, and the city view's shot from just before it opened (null outside the city view) */
  let answerOpen = false;
  let beforeAnswer: ReturnType<typeof rig.current> | null = null;
  /** The last answer closed in the city view: back to the shot from before it, else the whole GTA. Once. */
  function answerClosed() {
    if (!answerOpen) return;
    answerOpen = false;
    const back = beforeAnswer;
    beforeAnswer = null;
    if (!back) return frameCity('answer closed: whole GTA (it opened outside the city view)');
    camNote('answer closed: back to the view before it');
    rig.glide({ ...back, heading: rig.destination().heading }, 1.4);
  }
  /** when an answer last framed its nodes (the city view leaves that frame alone) */
  let answerFramedAt = -Infinity;
  let readyWall = Infinity;

  let rippleStart: number | null = null;
  /** the first reveal after the swarm: the city rises in a wave from you, then the faces arrive behind it */
  let wasCovered = false, entered = false, waveWall = -1;
  function entrance() {
    entered = true;
    camNote('entrance: the city rises from you');
    rippleStart = clock.now;
    waveWall = dotClock();
    for (const p of sprites.values()) if (p.born !== -2) p.born = -1;
  }
  // until the UI calls setCovered, the swarm stage is watched directly: when it folds away after
  // covering the map, that is the reveal
  // (it is opaque over the map: while it stands, the map draws only now and then)
  let stageSeen = false, stageUp = false;
  const stageWatch = window.setInterval(() => {
    if (wasCovered) return; // the UI says itself
    const st = document.querySelector('.sw-stage');
    const up = !!st && !st.classList.contains('folding');
    if (up === stageUp) return;
    stageUp = up;
    setCovered(up);
    if (up) stageSeen = true;
    else if (stageSeen && !entered) entrance();
  }, 120);
  function onPhase(phase: RoomsState['phase'], prev: RoomsState['phase']) {
    if (phase === 'candidates' && prev === 'enter') {
      rippleStart = clock.now;
      camNote('phase: candidates');
      rig.fly({ target: new THREE.Vector3(0, 0, 0), distance: 2300, tilt: 0.78 }, 2.2);
    }
    // a world opened straight to building or ready (a saved session) still rises: never a flat city
    if ((phase === 'building' || phase === 'ready') && rippleStart == null) rippleStart = clock.now;
    if (phase === 'building') camNote('phase: building');
    if (phase === 'building') rig.fly({ target: new THREE.Vector3(0, 0, -60), distance: 1900, tilt: 0.86 }, 2.5);
    if (phase === 'ready') {
      flyHome();
      // the landing is quiet: no bloom from you, no sparks or bounces (the map just settles)
    }
  }

  /**
   * Screen space the world may use: inside the top bar and pills, the side panels and the ask bar.
   * `right` is extra room for an answer column.
   */
  function insets(right = 0) {
    const ph = rooms().phase;
    const building = ph === 'building';
    const cs = useCity.getState();
    // the companion panel stands on the left whenever it is up: frame the map in what is left of it
    if (uiInsets) {
      // the UI says what it covers: frame in what is left, with a little air
      const u = uiInsets;
      // (`right` is the old reserve for an answer column on the right: the UI reports what it covers now)
      return { l: u.left + 24, t: Math.max(u.top + 24, 60), r: u.right + 24, b: u.bottom + 40 };
    }
    const live = !!document.querySelector('.companion:not(.off)');
    const left = building ? 330 : cs.calendar ? (cs.open ? 750 : companionReserve()) : Math.max(rooms().selected || cs.open ? 360 : 32, live ? companionReserve() : 0);
    return { l: left, t: 150, r: Math.max(building ? 350 : 32, right), b: 200 };
  }

  const scratch = new THREE.PerspectiveCamera();
  const pv = new THREE.Vector3();
  /**
   * Fly so every point lands inside the inset rectangle, solved by projecting with the real camera
   * model (perspective and tilt included) rather than a flat estimate.
   */
  function fit(pts: THREE.Vector3[], ins: { l: number; t: number; r: number; b: number }, o: { heading?: number; tilt?: number; k?: number; minD?: number; maxD?: number; dur?: number } = {}) {
    if (!pts.length) return;
    const cur = rig.current();
    // the map only turns when the user turns it: every framing keeps the bearing it has (o.heading is
    // the old preferred bearing, no longer applied; the compass's north-up is the one move that turns it)
    void o.heading;
    const heading = rig.destination().heading, tilt = rig.flat ? FLAT_TILT : o.tilt ?? Math.min(cur.tilt, 0.8);
    scratch.fov = cityView && !netOn ? 50 : camera.fov; scratch.aspect = W / H; scratch.near = camera.near; scratch.far = camera.far;
    scratch.updateProjectionMatrix();
    const target = new THREE.Vector3();
    for (const p of pts) target.add(p);
    target.divideScalar(pts.length).setY(0);
    const safeW = Math.max(200, W - ins.l - ins.r), safeH = Math.max(200, H - ins.t - ins.b);
    const scx = ins.l + safeW / 2, scy = ins.t + safeH / 2;
    const PAD = 26; // half a portrait plus a little air
    const minD = o.minD ?? 420, maxD = o.maxD ?? 4600;
    // a camera that went bad (NaN) starts again from the far end
    let d = Number.isFinite(cur.distance) && cur.distance > 0 ? cur.distance : maxD;
    // the look-at point stays within the points' own box: a pitched view of a far-flung set (a point
    // past the horizon) must not walk it off into the lake
    let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
    for (const p of pts) { bx0 = Math.min(bx0, p.x); bx1 = Math.max(bx1, p.x); bz0 = Math.min(bz0, p.z); bz1 = Math.max(bz1, p.z); }
    for (let it = 0; it < 14; it++) {
      CameraRig.position({ target, distance: d, tilt, heading }, scratch.position);
      scratch.lookAt(target);
      scratch.updateMatrixWorld();
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, behind = false;
      for (const p of pts) {
        pv.copy(p).project(scratch);
        if (pv.z > 1 || pv.z < -1) { behind = true; continue; }
        const x = ((pv.x + 1) / 2) * W, y = ((1 - pv.y) / 2) * H;
        // raised points are pillar caps: their label is ~180 px wide and sits above them
        const px = p.y > LABEL_Y ? 95 : PAD, pyTop = p.y > LABEL_Y ? 56 : PAD;
        x0 = Math.min(x0, x - px); x1 = Math.max(x1, x + px); y0 = Math.min(y0, y - pyTop); y1 = Math.max(y1, y + PAD);
      }
      if (behind || !Number.isFinite(x0)) { d = Math.min(maxD, d * 1.6); continue; }
      const sc = Math.max((x1 - x0) / safeW, (y1 - y0) / safeH, 0.2);
      const pxPerM = H / (2 * d * Math.tan((scratch.fov * Math.PI) / 360));
      const dx = ((x0 + x1) / 2 - scx) / pxPerM;
      const dy = ((y0 + y1) / 2 - scy) / (pxPerM * Math.max(0.35, Math.cos(tilt)));
      // screen right is (cos h, 0, -sin h) on the ground; screen down is towards the camera
      target.x += Math.cos(heading) * dx + Math.sin(heading) * dy;
      target.z += -Math.sin(heading) * dx + Math.cos(heading) * dy;
      target.x = Math.min(bx1, Math.max(bx0, target.x)); target.z = Math.min(bz1, Math.max(bz0, target.z));
      d = Math.min(maxD, Math.max(minD, d * (0.15 + 0.85 * sc)));
    }
    if (o.dur) rig.glide({ target, distance: d, tilt, heading }, o.dur);
    else rig.fly({ target, distance: d, tilt, heading }, o.k ?? 3.2);
  }

  /** Home: me, my rooms (pillar tops and labels included) and the people standing round them. */
  function homePoints(min = 0.5): THREE.Vector3[] {
    const pts = [new THREE.Vector3(0, PERSON_Y, 0)];
    for (const m of markers.values()) {
      if (m.ta < min || m.tr <= 0) continue;
      pts.push(new THREE.Vector3(m.spot.x, 0, m.spot.z));
      // the cap, and the label above it
      pts.push(new THREE.Vector3(m.spot.x, Math.max(LABEL_Y + 1, m.kind === 'event' ? m.height : 34), m.spot.z));
    }
    for (const p of sprites.values()) if (p.ta >= min) pts.push(new THREE.Vector3(p.tx, PERSON_Y, p.tz));
    return pts;
  }
  /** every home point inside the free area (with a little slack), as the camera stands now */
  function inFrame() {
    const ins = insets();
    camera.updateMatrixWorld();
    for (const p of homePoints()) {
      pv.copy(p).project(camera);
      const x = ((pv.x + 1) / 2) * W, y = ((1 - pv.y) / 2) * H;
      const pad = p.y > LABEL_Y ? 60 : 12;
      if (pv.z > 1 || x < ins.l + pad - 30 || x > W - ins.r - pad + 30 || y < ins.t + (p.y > LABEL_Y ? 40 : 0) - 30 || y > H - ins.b + 30) return false;
    }
    return true;
  }
  /**
   * Frame you, the nodes, and the arcs between you (their apex included), from the home heading and
   * tilt, with the zoom clamped: the same calm view as home, just closer.
   */
  function frameNodes(nodes: NodeRef[], rightPx: number, k: number, fromMe = true) {
    if (layoutDirty) relayout(); // a fresh highlight moves faces: frame where they are going
    if (cityView && !netOn) return frameOnLand(nodes, rightPx, fromMe);
    camNote('frame nodes');
    const me = new THREE.Vector3(0, PERSON_Y, 0);
    // a route between two other people is drawn link to link, not from you: frame just that chain
    const pts: THREE.Vector3[] = fromMe ? [me] : [];
    let prev: THREE.Vector3 | null = null;
    for (const n of nodes) {
      // a face hidden in a full room is about to step out: use where it is headed, not where it hid
      const sp = n.kind === 'person' ? sprites.get(n.id) : null;
      const p = sp ? new THREE.Vector3(sp.tx, PERSON_Y, sp.tz) : posOf(n);
      if (!p) continue;
      pts.push(p.clone().setY(n.kind === 'event' ? Math.max(LABEL_Y + 1, p.y) : PERSON_Y));
      const o = fromMe ? me : prev;
      prev = p;
      if (!o) continue;
      const span = Math.hypot(p.x - o.x, p.z - o.z);
      // the arc peaks halfway, this high (see Arcs.update)
      pts.push(new THREE.Vector3((p.x + o.x) / 2, arcLift(span) * 0.75, (p.z + o.z) / 2));
    }
    if (pts.length < 2) return flyHome();
    fit(pts, insets(rightPx), { heading: HOME_HEADING, tilt: 0.84, k, minD: 1500, maxD: 4600 }); // never closer than a few blocks
  }

  /**
   * The city view's frame for an answer: the nodes where they stand on the map, north up and nearly
   * top-down like the city frame itself, never closer than a few blocks and never further than the
   * GTA. No arc apexes and no low tilt: from the home heading a lakeshore route looked out over the
   * lake. You are in it only when you are inside the GTA.
   */
  function frameOnLand(nodes: NodeRef[], rightPx: number, withMe: boolean) {
    const pts: THREE.Vector3[] = [];
    const doors: THREE.Vector3[] = [];
    const inGta = (x: number, z: number) => { const l = toLatLng(origin, { x, z }); return l.lat > GTA.s && l.lat < GTA.n && l.lng > GTA.w && l.lng < GTA.e; };
    for (const n of nodes) {
      const sp = n.kind === 'person' ? sprites.get(n.id) : null;
      const p = sp ? new THREE.Vector3(sp.tx, 0, sp.tz) : posOf(n);
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z) || !inGta(p.x, p.z)) continue;
      pts.push(new THREE.Vector3(p.x, 0, p.z));
      if (n.kind !== 'person') doors.push(new THREE.Vector3(p.x, 0, p.z));
    }
    const me = new THREE.Vector3(0, 0, 0);
    if (withMe && inGta(0, 0)) pts.push(me);
    if (!pts.length) return frameCity();
    camNote(`frame answer: ${pts.map((p) => `${Math.round(p.x)},${Math.round(p.z)}`).join(' ')}`);
    fitStory(pts, doors, withMe ? me : null, insets(rightPx));
  }
  /**
   * The 3D frame for an answer: everything the answer is about stays on screen (the door, the
   * people, you). Close together, it is pitched and close; spread across the city, the camera faces
   * from you toward the door, so you sit near the foot of the frame and the door's beacon stands up
   * toward the horizon, pulled back and pitched as far as that takes (the whole city is drawn).
   */
  function fitStory(pts: THREE.Vector3[], doors: THREE.Vector3[], me: THREE.Vector3 | null, ins: { l: number; t: number; r: number; b: number }) {
    let span = 0;
    for (const a of pts) for (const b of pts) span = Math.max(span, Math.hypot(a.x - b.x, a.z - b.z));
    const c = (ps: THREE.Vector3[]) => ps.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(ps.length);
    const from = me ?? c(pts);
    const goal = doors.length ? c(doors) : c(pts);
    const f = goal.clone().sub(from);
    // a little off the line from you to the door, so the ties' arcs show their height and do not
    // stack into one straight stroke; pitched enough that the horizon and the city's volume read
    const heading = f.length() > 1500 ? Math.atan2(-f.x, -f.z) + 0.5 : HOME_HEADING;
    const tilt = span > 6000 ? 1.15 : 1.12;
    // the door's beacon counts: its light should stand in the frame, not just its foot
    const all = pts.concat(doors.map((d) => d.clone().setY(span > 6000 ? 900 : 300)));
    // the tie from you to each door arcs high over the city: its apex stays in the frame too
    if (me) for (const d of doors) { const L = Math.hypot(d.x - me.x, d.z - me.z); if (L > 1500) all.push(new THREE.Vector3((d.x + me.x) / 2, arcLift(L) * 0.75, (d.z + me.z) / 2)); }
    fit(all, ins, { heading, tilt, minD: 2600, maxD: 19000, k: 3.2, dur: 1.6 });
  }
  /** The most tilt the city view's controls allow at distance d (see the tick): tilted from the whole GTA, back toward the street close in. */
  const cityMaxTilt = (d: number) => { const t = Math.min(1, Math.max(0, (d - 70000) / (9000 - 70000))); return 0.5 + 0.72 * t * t * (3 - 2 * t); };
  /**
   * Fit in the city view, north up and tilted (3D by default: the skyline stands against the lake),
   * at a tilt the controls will hold at the distance it lands on: no snap when the flight ends.
   */
  function fitCity(pts: THREE.Vector3[], ins: { l: number; t: number; r: number; b: number }, o: { k?: number; minD: number; maxD: number }) {
    fit(pts, ins, { heading: 0, tilt: 0.5, ...o });
    const want = Math.min(1.12, cityMaxTilt(rig.destination().distance) - 0.02);
    if (Math.abs(want - 0.5) > 0.02) fit(pts, ins, { heading: 0, tilt: want, ...o });
  }

  /**
   * Frame just these nodes, tight in the free area (the UI's insets): one is a close-up on it, a few
   * are their own box. You are not added. One eased move, keeping the current bearing.
   */
  function frameOnly(nodes: NodeRef[], rightPx: number) {
    if (layoutDirty) relayout();
    let pts: THREE.Vector3[] = [];
    const doors: THREE.Vector3[] = [];
    for (const n of nodes) {
      const sp = n.kind === 'person' ? sprites.get(n.id) : null;
      const p = sp ? new THREE.Vector3(sp.tx, PERSON_Y, sp.tz) : posOf(n);
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
      const q = p.clone().setY(n.kind === 'event' ? Math.max(LABEL_Y + 1, p.y) : PERSON_Y);
      pts.push(q);
      if (n.kind !== 'person') doors.push(q);
    }
    if (!pts.length) return;
    camNote(`frame only: ${nodes.length}`);
    let span = 0;
    for (const a of pts) for (const b of pts) span = Math.max(span, Math.hypot(a.x - b.x, a.z - b.z));
    // spread over more than a few km: a frame that held them all is a flat, empty map with tiny faces.
    // Frame the densest group instead (the door and the people near it); the far ones get edge chips
    if (span > SPREAD && pts.length > 1) {
      const near = (c: THREE.Vector3) => pts.filter((p) => Math.hypot(p.x - c.x, p.z - c.z) < GROUP);
      // the door anchors it when people stand near it; a door far from everyone (an out-of-town
      // hackathon) gives way to where its people are
      const people = pts.filter((p) => !doors.includes(p));
      const densest = (people.length ? people : pts).reduce((best, p) => (near(p).length > near(best).length ? p : best), (people.length ? people : pts)[0]);
      const door = doors.find((d) => near(d).length >= 3);
      const anchor = door ?? densest;
      pts = near(anchor);
      span = 0;
      for (const a of pts) for (const b of pts) span = Math.max(span, Math.hypot(a.x - b.x, a.z - b.z));
    }
    const one = pts.length === 1;
    // pitched like the default view (never flatter than about 40 degrees), and close
    fit(pts, insets(rightPx), { tilt: 0.95, minD: one ? 650 : 900, maxD: 6000, dur: one ? 0.8 : 1.0 });
  }
  /**
   * Frame the people an answer names: their own bounding box in the free area, never closer than a
   * street view. When they are spread over most of the map, hold the whole map and let the highlight
   * show them instead of diving into one corner of it.
   */
  function framePeople(nodes: NodeRef[], rightPx: number) {
    if (layoutDirty) relayout();
    if (cityView && !netOn) return frameOnLand(nodes, rightPx, false);
    camNote('frame people');
    const pts: THREE.Vector3[] = [];
    for (const n of nodes) {
      const sp = n.kind === 'person' ? sprites.get(n.id) : null;
      const p = sp ? new THREE.Vector3(sp.tx, PERSON_Y, sp.tz) : posOf(n);
      if (p) pts.push(p.clone().setY(n.kind === 'event' ? Math.max(LABEL_Y + 1, p.y) : PERSON_Y));
    }
    if (pts.length < 2) return frameNodes(nodes, rightPx, 4);
    const span = (ps: THREE.Vector3[]) => {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (const p of ps) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
      return Math.hypot(x1 - x0, z1 - z0);
    };
    // rooms they stand in: faces within a room's reach of each other count once
    const groups: THREE.Vector3[] = [];
    for (const p of pts) if (!groups.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 420)) groups.push(p);
    const all = span(homePoints(0.2));
    if (groups.length >= 3 || (all > 0 && span(pts) > all * 0.45)) return flyHome(true, rightPx);
    fit(pts, insets(rightPx), { heading: HOME_HEADING, tilt: 0.84, k: 4, minD: 2600, maxD: 4600 });
  }

  /**
   * The city view: with the Toronto layer on (map view, world ready) the map opens out to the whole
   * city, rooms and venues easing to their city positions, and the camera eases back to hold it.
   * Turning it off puts every room back exactly where it stood.
   */
  const homeSpots = new Map<string, Spot>();
  /** the camera's shot when the city view opened: turning it off goes back there exactly */
  let homeShot: ReturnType<typeof rig.current> | null = null;
  const homeAnchors = new Map<string, { x: number; z: number }>();
  function setView(on: boolean) {
    if (on === cityView) return;
    cityView = on;
    setCityView(on);
    cityLayer.wide = on;
    const g = rooms().graph;
    if (on) {
      gta.load(origin);
      homeShot = rig.destination();
      homeSpots.clear(); homeAnchors.clear();
      for (const [id, m] of markers) homeSpots.set(id, m.spot);
      for (const [id, a] of anchorOf) homeAnchors.set(id, a);
    }
    if (g) {
      const { spots } = eventSpots(origin, g, wet);
      for (const [id, m] of markers) {
        const home = !on ? homeSpots.get(id) : undefined;
        let to: Spot | undefined = home;
        if (!to && m.kind === 'event') { const sp = spots.get(id); if (sp) to = on ? sp : roomFor(sp); }
        if (!to && m.kind === 'place') { const p = g.places[id]; if (p) to = dry(placeLatLng(origin, p), wet); }
        if (!to) continue;
        m.spot = to;
        if (m.kind === 'event') { const a = !on ? homeAnchors.get(id) : undefined; anchorOf.set(id, a ?? { x: to.x, z: to.z }); }
      }
    }
    cityDirty = true;
    layoutDirty = true;
    if (on) frameCity();
    else if (!netOn) {
      // back to exactly where the camera stood before (or headed, if it was still landing)
      camNote('city view off');
      if (homeShot && !rooms().selected && !rooms().answers.length) rig.glide({ ...homeShot, heading: rig.destination().heading }, 1.4);
      else flyHome();
      homeShot = null;
    }
  }
  /** Hold the visible city: you, your rooms and every venue inside the city's reach. */
  /** The ground the city view shows, as a lat/lng box with some margin (for per-viewport requests). */
  const ray = new THREE.Raycaster();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  function viewBBox(): [number, number, number, number] {
    const hits: THREE.Vector3[] = [];
    const d = rig.current().distance;
    for (const [x, y] of [[-1, 1], [1, 1], [-1, -1], [1, -1], [0, 0]]) {
      ray.setFromCamera(new THREE.Vector2(x, y), camera);
      const p = new THREE.Vector3();
      // a corner above the horizon reaches out along its ray as far as the haze
      if (!ray.ray.intersectPlane(groundPlane, p) || p.distanceTo(camera.position) > d * 4) p.copy(ray.ray.at(d * 4, new THREE.Vector3())).setY(0);
      hits.push(p);
    }
    const lls = hits.map((p) => toLatLng(origin, { x: p.x, z: p.z }));
    let w = Math.min(...lls.map((l) => l.lng)), e = Math.max(...lls.map((l) => l.lng)), s = Math.min(...lls.map((l) => l.lat)), n = Math.max(...lls.map((l) => l.lat));
    const mx = (e - w) * 0.15, my = (n - s) * 0.15;
    w -= mx; e += mx; s -= my; n += my;
    return [w, s, e, n];
  }
  rig.onIdle(() => { if (cityView) useCity.getState().setViewport(viewBBox()); });

  /** The last camera moves of the city view with why (window.__rooms.camLog): what moved it, when. */
  /**
   * Every camera write (window.__rooms.camLog, the last 60): why, how (set, fly, glide, stop, a
   * per-frame clamp, the user's own move), where it was and where it is going (`to`: the shot
   * written, a move's destination, never the camera's position at the time).
   */
  type CamRow = { at: number; why: string; kind: string; from: [number, number, number]; to: [number, number]; distance: number; tilt: number };
  const camLog: CamRow[] = [];
  let camWhy = '';
  /** the reason for the camera writes made in this task (a fit may write twice) */
  function camNote(why: string) {
    if (!camWhy) queueMicrotask(() => { camWhy = ''; });
    camWhy = why;
  }
  rig.onWrite = (kind, shot) => {
    if (!Number.isFinite(shot.distance)) return;
    const c = camera.position, t = rig.controls.target;
    camLog.push({ at: Math.round(performance.now()), why: kind === 'user' ? 'user' : kind === 'clamp' ? 'controls limit' : camWhy || 'unlabelled', kind,
      from: [Math.round(t.x), Math.round(t.z), Math.round(c.distanceTo(t))], to: [Math.round(shot.target.x), Math.round(shot.target.z)], distance: Math.round(shot.distance), tilt: +shot.tilt.toFixed(2) });
    if (camLog.length > 60) camLog.shift();
  };
  function frameCity(why = 'frame city') {
    camNote(why);
    if (layoutDirty) relayout();
    if (cityDirty) syncCity();
    // downtown in 3D: the skyline from the lake to Bloor, pitched so the horizon and the sky show
    // (the whole GTA from straight up read as a flat map); zooming out still reaches the GTA
    let pts = [[43.636, -79.398], [43.636, -79.368], [43.662, -79.398], [43.662, -79.368]]
      .map(([lat, lng]) => { const l = toLocal(origin, { lat, lng }); return new THREE.Vector3(l.x, 0, l.z); });
    // you at the heart of the frame with the people nearest you round you (the city box is the fallback)
    const mine = me();
    if (mine) {
      const near = [...sprites.values()].filter((p) => p !== mine && !p.hidden && p.tier >= 1 && p.ta > 0.5)
        .map((p) => ({ p, d: Math.hypot(p.x - mine.x, p.z - mine.z) })).filter((o) => o.d < 4500).sort((a, b) => a.d - b.d).slice(0, 10);
      if (near.length >= 3) {
        const cx = mine.x, cz = mine.z;
        // (not mirrored: a lakeside you would otherwise get a frame that is half lake)
        pts = [new THREE.Vector3(cx, PERSON_Y, cz), ...near.map((o) => new THREE.Vector3(o.p.x, PERSON_Y, o.p.z))];
      }
    }
    // one eased move of about a second and a half, then the camera holds still until the user acts
    // the free area: under the top bar (with room for the northern pillars above Newmarket and
    // Goodwood), above the ask bar, clear of the right-hand panels (an answer's column, or the
    // sources panel at the top right) and of an open card on the left
    const ins = insets(rooms().answers.length ? 448 : 0);
    // (on a phone the bottom sheet is the bottom inset: the city frames above it)
    fit(pts, { ...ins, t: Math.max(ins.t, 150), b: Math.max(ins.b, 140), r: Math.max(ins.r, 120) }, { heading: 0, tilt: 1.0, minD: 1800, maxD: 6000, dur: 1.4 });
  }

  /**
   * The city view never stays blank: if the camera went bad (NaN), or for a moment no venue of the
   * visible city is on screen while there are some, frame the city again.
   */
  let blankFor = 0;
  function healCity(dt: number) {
    if (!cityView || netOn) { blankFor = 0; return; }
    const p = camera.position, t = rig.controls.target;
    if (![p.x, p.y, p.z, t.x, t.y, t.z].every(Number.isFinite)) {
      console.warn('city view: camera lost, framing the city again');
      camNote('heal: camera NaN');
      rig.stop();
      rig.set({ target: new THREE.Vector3(0, 0, 0), distance: 200000, tilt: 0.42, heading: rig.current().heading });
      blankFor = 0;
      frameCity('heal: camera NaN');
      return;
    }
    // nothing of the city on screen, and the camera is off the GTA or out of range (a user zoomed
    // in on a quiet block is left alone)
    const d = rig.current().distance;
    const ll = toLatLng(origin, { x: t.x, z: t.z });
    const off = ll.lat < GTA.s - 0.3 || ll.lat > GTA.n + 0.3 || ll.lng < GTA.w - 0.4 || ll.lng > GTA.e + 0.4 || d < 30 || d > 320000;
    const lost = !rig.flying && useCity.getState().status === 'ready' && cityLayer.inside > 0 && cityLayer.onScreenInside === 0 && off;
    // a couple of frames is enough to be sure (a fling can cross the edge for one); then at once
    blankFor = lost ? blankFor + Math.min(dt, 0.1) : 0;
    if (blankFor > 0.15) { blankFor = 0; frameCity('heal: off the map'); }
  }

  function flyHome(dimmedToo = false, right = 0) {
    if (cityView) return answerOpen && !rooms().answers.length ? answerClosed() : frameCity('home');
    camNote('home');
    if (layoutDirty) relayout(); // a just-cleared highlight must not leave everything dimmed out of the frame
    // with an answer still open, home is the whole world (dimmed rooms included) beside its column
    fit(homePoints(dimmedToo ? 0.2 : 0.5), insets(right), { heading: HOME_HEADING, tilt: 0.86, k: 3.2, minD: 700 });
  }

  /* ---------- hover tag (the one DOM portrait on the map) ---------- */
  const tag = document.createElement('div');
  tag.className = 'ptag';
  // a solid card with a light shadow, over the faces and names: it has to read on a busy map
  Object.assign(tag.style, { background: '#fff', backdropFilter: 'none', webkitBackdropFilter: 'none', boxShadow: '0 2px 10px rgba(20,20,30,0.14), 0 0 0 1px rgba(20,20,30,0.07)', zIndex: '4' } as Partial<CSSStyleDeclaration>);
  dom.labels.appendChild(tag);
  let tagFor: string | null = null;
  /** the card's size, measured once per person (it only changes with its text) */
  let tagW = 0, tagH = 0;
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
    tagW = tag.offsetWidth; tagH = tag.offsetHeight;
  }

  /* ---------- edge chips: the answer's people who are off screen ---------- */
  const edgePool: HTMLButtonElement[] = [];
  const edgeV = new THREE.Vector3();
  function edgeChip(i: number) {
    let b = edgePool[i];
    if (!b) {
      b = document.createElement('button');
      b.type = 'button';
      Object.assign(b.style, { position: 'absolute', left: '0', top: '0', display: 'flex', alignItems: 'center', gap: '6px', height: '30px', padding: '0 10px 0 3px', borderRadius: '999px', border: 'none', cursor: 'pointer', font: '600 12px/1 Inter, system-ui, sans-serif', color: '#26262c', background: 'rgba(255,255,255,0.96)', boxShadow: '0 1px 3px rgba(20,20,30,0.16), inset 0 0 0 1.5px #d4552a', whiteSpace: 'nowrap', opacity: '0', transition: 'opacity 0.3s', willChange: 'transform', zIndex: '3' } as Partial<CSSStyleDeclaration>);
      const face = document.createElement('span');
      Object.assign(face.style, { width: '24px', height: '24px', borderRadius: '50%', background: '#e9e4de center/cover', display: 'grid', placeItems: 'center', font: '600 10px/1 Inter, system-ui, sans-serif', color: '#55545a', flex: 'none' } as Partial<CSSStyleDeclaration>);
      const name = document.createElement('span');
      const arrow = document.createElement('span');
      arrow.textContent = '→';
      Object.assign(arrow.style, { display: 'inline-block', color: '#d4552a', fontSize: '13px' } as Partial<CSSStyleDeclaration>);
      b.append(face, name, arrow);
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => { e.stopPropagation(); const id = b!.dataset.id; if (!id) return; const r = { kind: 'person' as const, id }; rooms().select(r); api.flyTo(r); });
      dom.labels.appendChild(b);
      edgePool[i] = b;
    }
    return b;
  }
  /** an answer's people beyond the frame: a chip on the edge of the free area, pointing their way */
  function edgeChips(s: ReturnType<typeof rooms>) {
    let n = 0;
    const edgeTaken: [number, number][] = [];
    const g = s.graph, hl = s.highlight;
    const was = new Set(chipped);
    chipped.clear();
    if (g && hl && dotsOn() && !netOn) {
      const ins = insets(0);
      // on a phone the chips are just the face and the arrow (a name each stacked them across the
      // map), at most four, and they keep clear of the map controls over the sheet
      const narrow = W < 520, cw = narrow ? 56 : 140, half = cw / 2;
      const x0 = ins.l + 8, x1 = W - ins.r - 8, y0 = ins.t + 8, y1 = H - ins.b - 8 - (narrow ? 44 : 0);
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      // a person the answer lists twice gets one chip; chips keep off the rooms' labels
      const once = new Set<string>();
      const labels: [number, number, number, number][] = [];
      for (const m of markers.values()) if (m.lr) labels.push(m.lr);
      // ...off the stacks' "+N" chips...
      for (const b of chipPool) if (b.style.opacity !== '0') { const m = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(b.style.transform); if (m) labels.push(b.dataset.last ? [+m[1], +m[2], 40, 20] : [+m[1] - 34, +m[2] - 10, 68, 20]); }
      // ...and off the faces that matter on the map (you, people you know, the answer's)
      for (const p of list) if (p.onScreen && p.so > 0.5 && p.da > 0.5 && (p.tier >= 1 || p.em > 0.5) && !chipped.has(p.id)) { const r = dotPx(p) / 2 + 2; labels.push([p.sx - r, p.sy - r, r * 2, r * 2]); }
      for (const node of hl.nodes) {
        if (node.kind !== 'person' || node.id === g.meId || n >= (narrow ? 4 : 6) || once.has(node.id)) continue;
        once.add(node.id);
        const p = sprites.get(node.id), P = g.people[node.id];
        if (!p || !P || p.so < 0.5) continue;
        // where the face is drawn: a face wholly in the free area needs no chip; one cut by an edge or
        // under the panel counts as off the map (chip only, its face and name hidden)
        faceAt(p, edgeV).project(camera);
        const behind = edgeV.z > 1;
        let sx = (edgeV.x * 0.5 + 0.5) * W, sy = (-edgeV.y * 0.5 + 0.5) * H;
        const r = dotPx(p) / 2 + (was.has(node.id) ? 14 : 2);
        if (!behind && sx - r > x0 && sx + r < x1 && sy - r > y0 && sy + r < y1) continue;
        chipped.add(node.id);
        if (behind) { sx = 2 * cx - sx; sy = 2 * cy - sy; }
        // from the free area's centre toward them, stopped at its edge
        const dx = sx - cx, dy = sy - cy;
        const k = Math.min(Math.abs((x1 - cx - half) / (dx || 1e-6)), Math.abs((y1 - cy - 18) / (dy || 1e-6)));
        const ax = cx + dx * Math.min(1, k), ay = cy + dy * Math.min(1, k);
        // chips heading the same way line up along the edge instead of piling on each other, and
        // never leave the free area; one with no room left is not drawn
        const side = Math.abs(ax - x0) < half + 10 || Math.abs(ax - x1) < half + 10;
        let ex = 0, ey = 0, ok = false;
        for (const t of [0, -1, 1, -2, 2, -3, 3, -4, 4]) {
          ex = Math.min(x1 - half, Math.max(x0 + half, ax + (side ? 0 : t * (cw + 6))));
          ey = Math.min(y1 - 15, Math.max(y0 + 15, ay + (side ? t * 36 : 0)));
          if (!edgeTaken.some(([qx, qy]) => Math.abs(qx - ex) < cw && Math.abs(qy - ey) < 34) && !labels.some(([lx, ly, lw, lh]) => ex + half > lx && ex - half < lx + lw && ey + 15 > ly && ey - 15 < ly + lh)) { ok = true; break; }
        }
        if (!ok) continue;
        edgeTaken.push([ex, ey]);
        const b = edgeChip(n++);
        if (b.dataset.id !== node.id) {
          b.dataset.id = node.id;
          const face = b.children[0] as HTMLSpanElement, name = b.children[1] as HTMLSpanElement;
          const src = portraitSrc(P.photoUrl ?? null, 64);
          face.style.backgroundImage = src ? `url("${src}")` : 'none';
          face.textContent = src ? '' : initials(P.name);
          name.textContent = P.name.split(/\s+/)[0];
          b.title = `${P.name}: off the map this way. Show them`;
        }
        const nm = b.children[1] as HTMLSpanElement;
        if (nm.style.display !== (narrow ? 'none' : '')) { nm.style.display = narrow ? 'none' : ''; b.style.padding = narrow ? '0 9px 0 3px' : '0 10px 0 3px'; }
        (b.children[2] as HTMLSpanElement).style.transform = `rotate(${Math.atan2(dy, dx).toFixed(3)}rad)`;
        b.style.transform = `translate3d(${ex.toFixed(1)}px, ${ey.toFixed(1)}px, 0) translate(-50%, -50%)`;
        b.style.opacity = '1';
        b.style.pointerEvents = 'auto';
      }
    }
    for (let i = n; i < edgePool.length; i++) { edgePool[i].style.opacity = '0'; edgePool[i].style.pointerEvents = 'none'; edgePool[i].dataset.id = ''; }
  }

  /* ---------- the headset table (./xr) ---------- */
  /** the map stops drawing while the table is up; the UI's own pause (the landing story) is kept apart */
  let inXr = false, pausedByUi = false;
  /** the ties the map drew last (the table draws the same ones) */
  let drawnTies: ArcSpec[] = [];
  /** a still copy of what the map shows, for the table: the area, faces, doors and the ties that are drawn */
  function xrSnapshot(): XrSnapshot {
    const s = rooms(), g = s.graph, ix = s.index, hl = s.highlight;
    const heading = rig.current().heading;
    if (!g || !ix) return { area: lastArea, origin, radius: EXTENT, heading, meId: '', people: [], pins: [], ties: [] };
    const known = knows(g, ix);
    const answer = new Set((hl?.nodes ?? []).map((n) => n.id));
    const sel = s.selected?.kind === 'person' ? s.selected.id : null;
    const evidence = (id: string) => {
      const e = (hl?.edges ?? []).find((x) => x.src.id === id || x.dst.id === id)
        ?? g.edges.find((x) => x.kind === 'teammate' && ((x.src.id === id && (x.dst.id === g.meId || known.has(x.dst.id))) || (x.dst.id === id && (x.src.id === g.meId || known.has(x.src.id)))));
      return e?.evidence ?? '';
    };
    const people: XrPerson[] = [];
    for (const [id, p] of sprites) {
      const P = g.people[id];
      if (!P) continue;
      const inAnswer = answer.has(id) || id === sel;
      if (id !== g.meId && p.tier < 1 && !inAnswer) continue;
      const evs = [...(ix.attended.get(id) ?? [])];
      const door = evs.find((e) => answer.has(e)) ?? homeEvent(g, ix, id) ?? null;
      people.push({
        id, name: P.name, photo: P.photoUrl, x: p.tx, z: p.tz, tier: id === g.meId ? 3 : p.tier, inAnswer,
        why: id === g.meId ? 'You' : evidence(id) || P.role || P.headline || P.publicRole || '',
        door: door ? g.events[door]?.name ?? '' : '',
      });
    }
    const pins: XrPin[] = [];
    for (const m of markers.values()) {
      const hot = answer.has(m.id) || !!m.beacon;
      if (!hot && m.ta < 0.1) continue;
      const kids = m.label.children;
      pins.push({ id: m.id, name: kids[0]?.textContent ?? m.id, sub: kids[1]?.textContent ?? '', x: m.spot.x, z: m.spot.z, hot });
    }
    pins.sort((a, b) => Number(b.hot) - Number(a.hot) || Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
    pins.length = Math.min(pins.length, 14);
    const on = new Set([...people.map((p) => p.id), ...pins.map((p) => p.id)]);
    const ties: XrTie[] = [];
    const seen = new Set<string>();
    const push = (a: string, b: string, tone: XrTie['tone'], main: boolean) => {
      const k = a < b ? a + '|' + b : b + '|' + a;
      if (a === b || seen.has(k) || !on.has(a) || !on.has(b) || ties.length >= 140) return;
      seen.add(k);
      ties.push({ a, b, tone, main });
    };
    // the ties the map is drawing, by their ends; else you to the people you built with, and theirs one hop on
    for (const t of drawnTies) {
      if (!t.ends || t.quiet) continue;
      const main = t.strength === 'strong' || t.strength === 'confirmed' || t.strength === 'path';
      const tone: XrTie['tone'] = t.tone === 'accent' || t.tone === 'ink' ? 'accent' : t.tone === 'soft' ? 'soft' : t.tone === 'grey' || t.strength === 'net' ? 'grey' : main ? 'accent' : 'soft';
      push(t.ends[0].id, t.ends[1].id, tone, main);
    }
    if (hl) for (const e of hl.edges) push(e.src.id, e.dst.id, 'accent', true);
    if (!ties.length) {
      for (const e of g.edges) if (e.kind === 'teammate' && (e.src.id === g.meId || e.dst.id === g.meId)) push(e.src.id, e.dst.id, 'accent', true);
      for (const e of g.edges) if (e.kind === 'teammate' && e.src.id !== g.meId && e.dst.id !== g.meId && (known.has(e.src.id) || known.has(e.dst.id))) push(e.src.id, e.dst.id, 'grey', false);
    }
    return { area: lastArea, origin, radius: EXTENT, heading, meId: g.meId, people, pins, ties };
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
      const asDots = dotsOn();
      if (!p.onScreen || (asDots ? p.da * p.so < 0.3 : p.a < 0.15 || p.s < 0.3)) continue;
      const rad = asDots ? dotPx(p) / 2 + 5 : (PORTRAIT_PX * p.s * (p.ring === 3 ? 1.3 : 1)) / 2 + 3;
      const d = Math.hypot(p.sx - x, p.sy - y);
      if (d < rad && (p.sz < bd)) { best = p; bd = p.sz; }
    }
    if (best) return { kind: 'person', id: best.of ?? best.id };
    // a room's or place's name opens it too
    for (const m of markers.values()) {
      const r2 = m.lr;
      if (r2 && m.alpha > 0.3 && x >= r2[0] - 4 && x <= r2[0] + r2[2] + 4 && y >= r2[1] - 4 && y <= r2[1] + r2[3] + 4) return { kind: m.kind, id: m.id };
    }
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
      if (d < 16 && d < bmd) { bm = m; bmd = d; }
    }
    return bm ? { kind: bm.kind, id: bm.id } : null;
  }

  /* ---------- pointer ---------- */
  let down: { x: number; y: number; hit: NodeRef | null; id: number; city: CityEvent | null } | null = null;
  const cityAt = (cx: number, cy: number) => {
    const r = host.getBoundingClientRect();
    return cityLayer.pick(cx - r.left, cy - r.top);
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    // the city's own badges, labels and chips handle their clicks: the map must not also act on them
    if ((e.target as Element | null)?.closest?.('.cl, .cl-n, .cl-edge')) { down = null; return; }
    const hit = pick(e.clientX, e.clientY);
    const cc = hit ? null : cityAt(e.clientX, e.clientY);
    down = { x: e.clientX, y: e.clientY, hit, id: e.pointerId, city: cc?.shown[0] ?? null };
    if (cc) {
      // a bead takes the press (no map pan starts under it) and answers at once
      cityLayer.press(cc.key);
      e.stopPropagation();
      e.preventDefault();
    }
    if (hit) {
      e.stopPropagation(); // the map controls never see a grab
      e.preventDefault();
    }
  };
  let cityLeave = 0;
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
    if ((e.target as Element | null)?.closest?.('.cl, .cl-n, .cl-edge')) return; // they keep their own hover
    const hit = pick(e.clientX, e.clientY);
    const cc = hit ? null : cityAt(e.clientX, e.clientY);
    host.style.cursor = hit ? 'grab' : cc ? 'pointer' : '';
    rooms().hover(hit);
    // a short grace before a city hover lets go, so the pointer can cross the gap to its label
    if (cityLeave) { clearTimeout(cityLeave); cityLeave = 0; }
    if (cc || hit) useCity.getState().hover(cc?.key ?? null);
    else if (useCity.getState().hovered) cityLeave = window.setTimeout(() => { cityLeave = 0; if (!host.querySelector('.cl:hover, .cl-n:hover')) useCity.getState().hover(null); }, 240);
  };
  const onUp = (e: PointerEvent) => {
    if (!down || e.pointerId !== down.id) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    const hit = down.hit;
    const cityHit = down.city;
    down = null;
    if (moved > 4) return;
    const s = rooms();
    if (s.phase === 'enter' || s.phase === 'candidates') return;
    if (!hit && cityHit) { cityLayer.onOpen(cityHit); return; }
    if (!hit && useCity.getState().open) useCity.getState().openEvent(null);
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
  const onLeave = () => { rooms().hover(null); useCity.getState().hover(null); };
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
    wake();
    W = host.clientWidth; H = host.clientHeight;
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
  });
  ro.observe(host);

  /** The screen rects of the UI panels, so no label hides under one (refreshed a few times a second). */
  let chromeAt = 0, chromeCache: [number, number, number, number][] = [];
  const CHROME = '.companion, .topbar, .side, .herenow, .answers > .card, .conn-card:not(.off), .askwrap .ask, .askwrap .sugg, .askwrap .hits, .corner .mode, .city-card:not(.off), .cal:not(.off)';
  function chromeRects() {
    const t = performance.now();
    if (t - chromeAt < 250) return chromeCache;
    chromeAt = t;
    chromeCache = [];
    for (const el of document.querySelectorAll<HTMLElement>(CHROME)) {
      if (el.closest('.off') || getComputedStyle(el).opacity === '0') continue;
      const b = el.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) chromeCache.push([b.left, b.top, b.width, b.height]);
    }
    return chromeCache;
  }

  /* ---------- per-frame simulation ---------- */
  const spring = (x: number, v: number, to: number, k: number, z: number, dt: number): [number, number] => {
    const c = 2 * Math.sqrt(k) * z;
    v += (k * (to - x) - c * v) * dt;
    return [x + v * dt, v];
  };
  const list: PersonSprite[] = [];
  let hoverId: string | null = null;
  let shadowKey = '';
  /**
   * Render on demand: with the camera still and nothing changing, the map neither updates nor draws.
   * Anything that can change the picture wakes it for a moment (input, the store, the UI's calls, photos
   * and areas landing, a resize); flights, drags, streaming tiles and the build keep it awake.
   */
  const asleep = () => !forcing() && performance.now() > wakeUntil && (!restless || restlessFrames > 900) && !rig.flying && !rig.active && rooms().phase === 'ready' && !cityTiles.busy && !skyline.busy && !inXr;
  for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'keydown', 'touchstart', 'touchmove'] as const) host.addEventListener(ev, () => wake(), { passive: true });
  window.addEventListener('keydown', () => wake(), { passive: true });
  atlas.onChange = () => wake(400);
  const unTick = clock.onTick((dt, now) => {
    if (asleep()) return;
    // judged afresh each frame: this tick and the draw after it set it again if anything still moves
    restlessFrames = restless ? restlessFrames + 1 : 0;
    restless = false;
    healCity(dt); // first: a lost camera must not stop the rest of the frame
    const ws = wantSpacing();
    if (!netOn && !rig.flying && Math.abs(ws - spacing) / spacing > 0.08) { spacing = ws; layoutDirty = true; }
    // while the world builds, and just after it lands untouched, keep every room in the free area
    { const ph = rooms().phase, st = rooms();
      // never while the city view is open: it frames itself once and then holds still
      const watch = !cityView && !(useCity.getState().on && ph === 'ready') && (ph === 'building' || (ph === 'ready' && st.readyAt != null && now - st.readyAt < 25 && rig.touchedAt < readyWall && !st.selected && !st.highlight && !st.answers.length && st.view === 'map'));
      if (watch && !rig.flying && now - lastFrameAt > 1.6 && !inFrame()) { lastFrameAt = now; flyHome(); } }
    // for the first seconds in the network view, refit whenever the settling groups drift out of frame
    if (netOn && !rig.flying && rig.touchedAt < netWall && performance.now() - netWall < 10000 && performance.now() - netFitAt > 900 && !netInFrame()) frameNetwork();
    { const close = rig.current().distance < 950; if (close !== wasClose) { wasClose = close; layoutDirty = true; } }
    if (layoutDirty) relayout();
    // ripple: the wave front moves out from the user at ~420 m/s once the build starts
    // the wave speeds up as it goes: your blocks rise first, then the city out to the horizon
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
      // still moving to a new place (a zoom respaces the map), fading or easing in size: stay awake,
      // or the map sleeps with faces caught mid-way, piled on each other
      if (Math.abs(p.tda - p.da) > 0.01 || Math.abs(p.tx - p.x) + Math.abs(p.ty - p.y) + Math.abs(p.tz - p.z) > 0.3 || Math.abs(p.vx) + Math.abs(p.vz) > 0.5 || Math.abs(p.tem - p.em) > 0.01 || Math.abs((hoverId === p.id ? 1 : 0) - p.lift) > 0.01) stir();
      if (p.pop < 1) { p.pop = Math.min(1, p.pop + dt / POP); stir(); }
      p.da += (p.tda - p.da) * Math.min(1, dt * 5);
      p.em += (p.tem - p.em) * Math.min(1, dt * 6);
      if (dotsOn() && p.born === -1 && p.tda > 0.05) bear(p, births++);
      list.push(p);
    }
    births = 0;
    const pinScale = cityView ? 1 + Math.max(0, rig.current().distance - 12000) / 2600 : 1;
    for (const m of markers.values()) {
      for (let i = 0; i < sub; i++) [m.rise, m.vr] = spring(m.rise, m.vr, m.tr, 34, 0.55, h);
      if (Math.abs(m.ta - m.alpha) > 0.01 || Math.abs(m.tr - m.rise) > 0.005) stir();
      m.alpha += (m.ta - m.alpha) * Math.min(1, dt * 6);
      { const gp = m.group.position, f = Math.min(1, dt * 5); gp.x += (m.spot.x - gp.x) * f; gp.z += (m.spot.z - gp.z) * f; }
      // from the whole-GTA height a room is a small accent pin: it grows with the camera's distance
      // so it stays a few pixels on screen instead of vanishing
      m.group.scale.setScalar(pinScale);
      m.opacity.value = m.alpha * Math.min(1, m.rise * 1.5);
      if (m.kind === 'event') {
        const beam = m.group.children[0], cap = m.group.children[1];
        beam.scale.y = Math.max(0.01, m.height * m.rise);
        // widths are held in screen pixels, measured where the column comes nearest the camera: a
        // close camera must never see a pillar or beacon as a slab (or its cap as a blob)
        const gp = m.group.position, cp = camera.position, top = m.height * m.rise * pinScale;
        const ny = Math.min(Math.max(cp.y, 0), top);
        const near = Math.max(1, Math.hypot(cp.x - gp.x, cp.y - ny, cp.z - gp.z));
        const mPerPx = (2 * near * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, H) / pinScale;
        // a beacon is a slim soft column (about 5 px wide); a plain pillar 7 m, at most 7 px
        const bw = m.beacon ? 2.6 * mPerPx : Math.min(7, 3.5 * mPerPx);
        beam.scale.x += (bw - beam.scale.x) * Math.min(1, dt * 4); beam.scale.z = beam.scale.x;
        cap.position.y = m.height * m.rise;
        // the cap stands at the top: its own distance sets its size (a 7 px dot for a beacon, at most 9 px)
        const capD = Math.max(1, Math.hypot(cp.x - gp.x, cp.y - top, cp.z - gp.z));
        const capMpp = (2 * capD * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, H) / pinScale;
        cap.scale.setScalar((m.beacon ? 3.5 * capMpp : Math.min(9, 4.5 * capMpp)) * Math.max(0.01, m.rise));
        m.solid.value = (m.solid.value as number) + ((m.beacon ? 1 : 0) - (m.solid.value as number)) * Math.min(1, dt * 4);
      } else {
        const d = m.group.getObjectByName('diamond')!;
        // a place marker stands still: a map of spinning, bobbing pins reads as noise
        d.rotation.y = 0.4;
        d.position.y = 34;
        d.scale.set(7 * m.rise, 10 * m.rise, 7 * m.rise);
      }
    }
    youRing.scale.setScalar(30); // still: the map does not breathe
    // the network view stands further back: keep its faces out of the haze
    // the Toronto layer holds still: a drifting city makes every badge and chip swim
    // the map never turns on its own: no idle orbit, no drift (the user turns it)
    rig.drift = 0;
    // the city view may stand further back; on the way home the limit follows the camera down
    ground.scale.setScalar(cityView ? 60 : 1); // the plane's edge would show from the city view's height
    // the city view is tilted (3D) from the whole GTA down, tilting back further toward the street;
    // straight down only when the user turns it there
    {
      const c = rig.controls, d = rig.current().distance;
      const free = !cityView || rig.flying;
      c.minPolarAngle = 0;
      c.maxPolarAngle = rig.flat && !rig.flying ? FLAT_TILT : free ? 1.22 : cityMaxTilt(d);
      // 3D: far out the pitch eases flatter, and back to where it was as you zoom in, unless you set it
      if (wasFlying && !rig.flying) pitchGoal = Math.max(0.3, rig.current().tilt);
      wasFlying = rig.flying;
      if (cityView && !rig.flat && !rig.flying && !rig.userTilted && !rig.active) {
        const now = rig.current().tilt, want = Math.min(pitchGoal, cityMaxTilt(d) - 0.02);
        if (Math.abs(now - want) > 0.004) rig.pitch(now + (want - now) * Math.min(1, dt * 3));
      }
      flat.value += ((viewMode === '2d' ? 1 : 0) - (flat.value as number)) * Math.min(1, dt * 6);
      const show = cityView && !netOn && rooms().view === 'map' && rooms().phase === 'ready';
      if (show !== mapUiOn) { mapUiOn = show; mapUi.setVisible(show); }
      if (show) mapUi.setBearing(rig.current().heading);
      // the swarm's dock sits bottom right while agents work: stand above it
      if (show && performance.now() - dockAt > 400) {
        dockAt = performance.now();
        const dock = document.querySelector('.sw-dock')?.getBoundingClientRect();
        mapUi.setBottom(Math.max(dock && dock.height > 0 ? window.innerHeight - dock.top + 10 : 34, uiInsets ? uiInsets.bottom + 12 : 0));
        mapUi.setRight(uiInsets ? uiInsets.right + 16 : 16);
      }
    }
    rig.controls.maxDistance = cityView ? 300000 : Math.max(7000, Math.min(300000, rig.current().distance + 1));
    cityFade.value += ((rooms().view === 'network' ? 1 : 0) - cityFade.value) * Math.min(1, dt * 3);
    // the city view looks wider (50 degrees against 32): at its pitch the horizon and the sky come into frame
    { const want = cityView && !netOn ? 50 : 32; if (Math.abs(camera.fov - want) > 0.05) { camera.fov += (want - camera.fov) * Math.min(1, dt * 4); camera.updateProjectionMatrix(); } }
    if (cityDirty) syncCity();
    const cityOn = useCity.getState().on && rooms().view === 'map' && (rooms().phase === 'ready' || rooms().phase === 'building');
    cityLayer.setOn(cityOn);
    cityLayer.onlyMine = !useCity.getState().open; // the city's beads only while one of its events is open
    // the layer is on by default: fetch its events once the world is up, whoever opened it
    if (cityOn && useCity.getState().status === 'idle') void useCity.getState().load();
    // wait for the event list so the view frames once, not again when the venues arrive
    { const cs = useCity.getState().status; setView(cityOn && rooms().phase === 'ready' && !netOn && (cs === 'ready' || cs === 'error')); }
    cityLayer.tick(dt, camera.position, (d) => H / (fov() * Math.max(1, d)));
    gta.tick(cityView && !netOn, dt);
    rig.update(dt);
    {
      // the skyline's level of detail, and the sun's shadow following the view over the city
      const d = rig.current().distance;
      skyline.tick(d);
      cityTiles.tick(rig.controls.target, cityView && !netOn);
      const t0 = cityView ? rig.controls.target : ORIGIN0;
      // in steps (size ×1.15, position a quarter of the frame), so the cached shadow map holds
      const half = cityView ? Math.min(7000, Math.max(1800, 1800 * 1.15 ** Math.round(Math.log(Math.max(1, d * 0.6) / 1800) / Math.log(1.15)))) : 1800;
      const step = half / 4, t = { x: Math.round(t0.x / step) * step, z: Math.round(t0.z / step) * step };
      // redraw the shadows when their frame moves, the LOD band changes, the skyline lands, or buildings rise / sink
      const key = `${t.x},${t.z},${half},${Math.round(Math.log(Math.max(1, d)) / 0.12)},${skyline.triangles}`;
      const moving = (ripple.value as number) < EXTENT * 1.4 || Math.abs((cityFade.value as number) - (rooms().view === 'network' ? 1 : 0)) > 0.002;
      if (key !== shadowKey || moving) { shadowKey = key; sun.shadow.needsUpdate = true; }
      if (sc.right !== half || sun.target.position.x !== t.x || sun.target.position.z !== t.z) {
        sun.target.position.set(t.x, 0, t.z);
        sun.position.set(t.x - 900, 1600, t.z + 700).sub(sun.target.position).normalize().multiplyScalar(Math.max(2000, half * 1.2)).add(sun.target.position);
        sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half; sc.far = Math.max(5000, half * 3);
        sc.updateProjectionMatrix();
      }
    }
    depthRange(); // after the move: a long frame on a fast zoom-out must not leave the ground behind the haze
    if (rig.flying) arcs.hideTip();
  });
  /** The city view runs from the whole GTA down to a block: haze and the depth range follow the camera. */
  function depthRange() {
    const d = rig.current().distance;
    if (!Number.isFinite(d)) return;
    const f = scene.fog as THREE.Fog;
    // the city view shows every building to the horizon: only a faint tint for depth, never a fade
    f.near = netOn ? 9000 : cityView ? Math.max(30000, d * 8) : 3200; f.far = netOn ? 16000 : cityView ? Math.max(240000, d * 40) : 9000;
    const near = cityView ? Math.max(4, d / 60) : 4, far = cityView ? Math.max(90000, d * 30) : 24000;
    if (camera.near !== near || camera.far !== far) { camera.near = near; camera.far = far; camera.updateProjectionMatrix(); }
  }

  const fov = () => 2 * Math.tan((camera.fov * Math.PI) / 360);
  /** the camera's last pose, and when it last moved: a still view redraws at half rate */
  const lastPose = new THREE.Matrix4();
  function draw() {
    camera.updateMatrixWorld();
    // the camera moved by a path we did not see (the controls' damping): stay awake while it settles
    if (!lastPose.equals(camera.matrixWorld)) { lastPose.copy(camera.matrixWorld); wake(600); }
    if (asleep()) { lastDraw = 0; return; }
    probe();
    const scale = fov() / H;
    people.pxScale.value = scale * PORTRAIT_PX / PORTRAIT_PX;
    particles.pxScale.value = scale;
    camera.updateMatrixWorld();
    const asDots = dotsOn();
    people.write(asDots ? noPortraits : list, camera, PORTRAIT_PX);
    dots.pxScale.value = flow.pxScale.value = scale;
    dots.now.value = flow.now.value = dotClock();
    writeDots();
    // screen cache for picking, labels and the hover tag
    for (const p of list) {
      const s = asDots ? project(faceAt(p, v3, p.lift)) : project(v3.set(p.x, p.y + p.lift * 6, p.z));
      p.sx = s.x; p.sy = s.y; p.sz = v3.z; p.onScreen = s.ok && (asDots ? p.da * p.so > 0.3 && (p.born < 0 || dotClock() - p.born > 1.1) : p.a > 0.01);
    }
    // the stacks' "+N" chips sit just right of the last face as drawn (faces ease; a chip placed from
    // the stack's target lagged them and looked loose)
    if (asDots) for (const b of chipPool) {
      if (b.style.opacity === '0' || !b.dataset.last) continue;
      const p = sprites.get(b.dataset.last);
      if (!p || !p.onScreen) continue;
      b.style.transform = `translate3d(${(p.sx + dotPx(p) / 2 + 5).toFixed(1)}px, ${(p.sy - 10).toFixed(1)}px, 0)`;
    }
    nameFaces();
    fanLeaders();
    const s = rooms();
    const sel = s.selected;
    const focusLabels = new Set<string>();
    if (sel && s.graph) for (const e of connectionsOf(s.graph, sel)) focusLabels.add(otherEnd(e, sel).id);
    // an answer's room or place always keeps its name
    if (s.highlight) for (const n of s.highlight.nodes) if (n.kind !== 'person') focusLabels.add(n.id);
    // labels: the most important first, none drawn over another, over a portrait or under the top bar
    const cands: { m: Marker; x: number; y: number; pri: number }[] = [];
    // the city view from far up: room names give way to the town names, the lake and the freeways,
    // and fade back in on the way down to about the downtown scale (hover and selection always show)
    const roomNames = cityView ? Math.min(1, Math.max(0, (16000 - rig.current().distance) / 6000)) : 1;
    for (const m of markers.values()) {
      const topY = (m.kind === 'event' ? m.height * m.rise : 34) * m.group.scale.y;
      const base = project(v3.set(m.spot.x, 0, m.spot.z));
      const top = project(v3.set(m.spot.x, topY, m.spot.z));
      m.sx = base.x; m.sy = base.y; m.topY = top.y; m.onScreen = base.ok && top.ok;
      const forced = sel?.id === m.id || focusLabels.has(m.id) || s.hovered?.id === m.id;
      const want = m.onScreen && m.alpha > 0.3 && m.rise > 0.4 && (forced || (!sel && !netOn && roomNames > 0.02 && realDist(m) < FAR_LABEL));
      m.lk = forced ? 1 : roomNames;
      m.lr = null;
      if (want) cands.push({ m, x: top.x, y: top.y, pri: (s.hovered?.id === m.id ? 1e6 : 0) + (sel?.id === m.id ? 1e5 : 0) + (forced ? 1e4 : 0) + (m.kind === 'event' ? 1000 + m.height : 40) });
      else m.label.style.opacity = '0';
    }
    cands.sort((a, b) => b.pri - a.pri);
    let leaders = '', pins = '';
    const placed: [number, number, number, number][] = [];
    const faces: [number, number, number, number][] = [];
    if (asDots) {
      for (const p of list) if (p.onScreen && p.da * p.so > 0.5) { const r = dotPx(p) / 2 + 3; faces.push([p.sx - r, p.sy - r, r * 2, r * 2]); }
      // the stacks' "+N" chips and the names under faces are part of the people too
      for (const b of chipPool) if (b.style.opacity !== '0') { const m = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(b.style.transform); if (m) faces.push([+m[1], +m[2], 34, 20]); }
    }
    else for (const p of list) if (p.onScreen && p.ta > 0.5) faces.push([p.sx - 15, p.sy - 15, 30, 30]);
    // a budget: a handful of room names at once (the most relevant), the rest fade until asked about
    // fewer at the default zoom (people first), more as you come in
    // and fewer on a small screen (what is left of a phone above its sheet holds two or so)
    const freeArea = Math.max(0, W - (uiInsets?.left ?? 0) - (uiInsets?.right ?? 0)) * Math.max(0, H - (uiInsets?.top ?? 0) - (uiInsets?.bottom ?? 0));
    const LABEL_BUDGET = Math.max(1, Math.round((cityView ? Math.min(7, Math.max(2, 2 + (4200 - rig.current().distance) / 600)) : 5) * Math.min(1, Math.max(0.35, freeArea / 1.0e6))));
    let budget = LABEL_BUDGET;
    const clash = (r: [number, number, number, number], set: [number, number, number, number][], pad: number) =>
      set.some((p) => r[0] < p[0] + p[2] + pad && p[0] < r[0] + r[2] + pad && r[1] < p[1] + p[3] + pad && p[1] < r[1] + r[3] + pad);
    const overlap = (r: [number, number, number, number], set: [number, number, number, number][]) => {
      let a = 0;
      for (const p of set) a += Math.max(0, Math.min(r[0] + r[2], p[0] + p[2]) - Math.max(r[0], p[0])) * Math.max(0, Math.min(r[1] + r[3], p[1] + p[3]) - Math.max(r[1], p[1]));
      return a;
    };
    // "+N" badges under rooms that hold more people than they show
    for (const [ev, c] of crowdOf) {
      const m = markers.get(ev);
      let b = badges.get(ev);
      const want = !netOn && !cityView && c.hidden > 0 && !!m && m.onScreen && m.alpha > 0.5;
      if (!want) { if (b) b.style.opacity = '0', b.style.pointerEvents = 'none'; continue; }
      if (!b) {
        b = document.createElement('button');
        b.className = 'crowd-badge';
        b.addEventListener('pointerdown', (e) => e.stopPropagation());
        b.addEventListener('click', () => { const r = { kind: 'event' as const, id: ev }; rooms().select(r); api.flyTo(r); });
        dom.labels.appendChild(b);
        badges.set(ev, b);
      }
      const ctr = project(v3.set(m!.spot.x, PERSON_Y, m!.spot.z));
      const side = project(v3.set(m!.spot.x + spacing, PERSON_Y, m!.spot.z));
      const px = Math.hypot(side.x - ctr.x, side.y - ctr.y);
      b.textContent = `+${c.hidden}`;
      b.title = `${c.n} people were here. Show everyone`;
      b.style.transform = `translate3d(${ctr.x.toFixed(1)}px, ${(ctr.y + px * 2 + 22).toFixed(1)}px, 0)`;
      b.style.opacity = String(Math.min(1, m!.alpha));
      b.style.pointerEvents = 'auto';
      // the badge is ~40x24 centred there; labels keep clear of it
      placed.push([ctr.x - 22, ctr.y + px * 2 + 22 - 12, 44, 24]);
    }
    const chrome = chromeRects();
    // below the top bar (and anything hanging under it), with clear air: no label ever touches it
    let TOP = 92;
    for (const r of chrome) if (r[1] < 40 && r[3] < 140 && r[2] > W * 0.5) TOP = Math.max(TOP, r[1] + r[3] + 14);
    const nowMs = performance.now();
    for (const c of cands) {
      // measured again now and then: a size read while the label was hidden, or before the web font
      // arrived, is wrong, and a wrong size lets labels overlap and creep under the top bar
      if (!c.m.lw || !c.m.lAt || nowMs - c.m.lAt > 2000) {
        const ow = c.m.label.offsetWidth, oh = c.m.label.offsetHeight;
        if (ow > 0 && oh > 0) { c.m.lw = ow; c.m.lh = oh; c.m.lAt = nowMs; }
      }
      const w = c.m.lw || 160, h = c.m.lh || 40;
      // events sit above their cap (see .wl-event), places beside their diamond (.wl-place); when the
      // natural spot is taken, try higher, then either side, then below
      const up = h + 6;
      const opts: [number, number][] = c.m.kind === 'event'
        ? [[0, 0], [0, -up], [w / 2 + 16, h / 2 + 12], [-(w / 2 + 16), h / 2 + 12], [w / 2 + 16, -(h / 2)], [-(w / 2 + 16), -(h / 2)], [0, -2 * up], [w + 8, -up], [-(w + 8), -up], [0, -3 * up], [w / 2 + 16, h + 34], [-(w / 2 + 16), h + 34]]
        : [[0, 0], [-(w + 20), 0], [0, -(h + 4)], [0, h + 4]];
      // every spot is a rect kept on screen, under the top bar and clear of the panels
      const spot = (dx: number, dy: number) => {
        let x = c.x + dx, y = c.y + dy;
        const r: [number, number, number, number] = c.m.kind === 'event' ? [x - w / 2, y - h - 12, w, h] : [x + 10, y - h / 2, w, h];
        if (r[1] < TOP) { y += TOP - r[1]; r[1] = TOP; }
        // inside the free area: never cut by the screen's edge or tucked under a side panel
        const L = (uiInsets?.left ?? 0) + 8, R = W - (uiInsets?.right ?? 0) - 8;
        if (r[0] < L) { x += L - r[0]; r[0] = L; }
        if (r[0] + w > R) { x -= r[0] + w - R; r[0] = R - w; }
        return { x, y, r };
      };
      let best: { x: number; y: number; r: [number, number, number, number]; cost: number } | null = null;
      // a room of mine always gets its name: when every spot touches a face, take the one touching least
      const mustShow = c.pri >= 1e4;
      if (!mustShow && budget <= 0) { c.m.label.style.opacity = '0'; c.m.lr = null; continue; }
      // last frame's spot first (hysteresis: a label does not hop between spots as the camera moves)
      const order = opts.map((_, i) => i);
      if (c.m.lopt != null && c.m.lopt < opts.length) { order.splice(order.indexOf(c.m.lopt), 1); order.unshift(c.m.lopt); }
      for (const oi of order) {
        const [dx, dy] = opts[oi];
        const o = { ...spot(dx, dy), oi };
        // a venue's name gives way to the rooms' names with room to spare
        if (clash(o.r, placed, c.m.kind === 'place' && c.pri < 1e4 ? 12 : 4) || clash(o.r, chrome, 6)) continue;
        const cost = overlap(o.r, faces);
        if (!best || cost < best.cost) best = { ...o, cost };
        if (cost === 0) break;
      }
      if (best && (mustShow || best.cost === 0)) {
        if (!mustShow) budget--;
        c.m.lopt = (best as { oi?: number }).oi;
        placed.push(best.r);
        c.m.lr = best.r;
        c.m.label.style.transform = `translate3d(${best.x.toFixed(1)}px, ${best.y.toFixed(1)}px, 0)`;
        c.m.label.style.opacity = String(Math.min(1, c.m.alpha) * c.m.lk);
        if (c.m.kind === 'event' && c.m.alpha * c.m.lk > 0.5) {
          // from the nearest point of the label's lower edge down to the door's top: a leader and a pin
          const r = best.r, lx = Math.min(r[0] + r[2] - 10, Math.max(r[0] + 10, c.x)), ly = r[1] + r[3];
          if (Math.hypot(lx - c.x, ly - c.y) > 6) leaders += `M${lx.toFixed(1)} ${ly.toFixed(1)}L${c.x.toFixed(1)} ${c.y.toFixed(1)}`;
          pins += `M${(c.x + 3).toFixed(1)} ${c.y.toFixed(1)}a3 3 0 1 0 -6 0a3 3 0 1 0 6 0`;
        }
      } else { c.m.label.style.opacity = '0'; c.m.lr = null; }
    }
    if (leaderPath.getAttribute('d') !== leaders) leaderPath.setAttribute('d', leaders);
    if (leaderPins.getAttribute('d') !== pins) leaderPins.setAttribute('d', pins);
    { const d = rig.current().distance; gta.draw(project, d, chrome, [...placed, ...cityLayer.taken, ...(asDots ? faces : [])], TOP, (d * fov()) / H); }
    cityLayer.draw(project, (d) => H / (fov() * Math.max(1, d)), chrome, asDots ? [...placed, ...faces] : placed, camera.position, TOP);
    edgeChips(s);
    if (tagFor) {
      const p = sprites.get(tagFor);
      if (p && p.onScreen) {
        // under the face if that is clear, else above, right or left: wherever it covers the fewest
        // other faces, names and chips (and stays on screen)
        const r = asDots ? dotPx(p) / 2 : (PORTRAIT_PX * (1 + p.lift * 0.35)) / 2;
        const w = tagW || 160, h = tagH || 40;
        const spots: [number, number][] = [[p.sx, p.sy + r + 8], [p.sx, p.sy - r - 8 - h], [p.sx + r + 10 + w / 2, p.sy - h / 2], [p.sx - r - 10 - w / 2, p.sy - h / 2]];
        // the names under fan faces count too
        const covers = [...faces];
        for (const el of namePool) {
          if (el.style.opacity === '0' || !el.textContent) continue;
          const m = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(el.style.transform);
          // (its own name is the card's to cover: the card says it)
          if (m && Math.abs(+m[1] - p.sx) > 1) { const nw = el.textContent.length * 6.6 + 4; covers.push([+m[1] - nw / 2, +m[2], nw, 15]); }
        }
        const L = (uiInsets?.left ?? 0) + 4, R = W - (uiInsets?.right ?? 0) - 4, T = (uiInsets?.top ?? 0) + 4, B = H - (uiInsets?.bottom ?? 0) - 4;
        let best = spots[0], bestCost = Infinity;
        for (const [x, y] of spots) {
          const x0 = x - w / 2;
          let cost = x0 < L || x0 + w > R || y < T || y + h > B ? 1e6 : 0;
          for (const f of covers) {
            if (Math.abs(f[0] + f[2] / 2 - p.sx) < 1 && Math.abs(f[1] + f[3] / 2 - p.sy) < 1) continue; // the hovered face itself
            const ox = Math.min(x0 + w, f[0] + f[2]) - Math.max(x0, f[0]), oy = Math.min(y + h, f[1] + f[3]) - Math.max(y, f[1]);
            if (ox > 0 && oy > 0) cost += ox * oy;
          }
          if (cost < bestCost - 1) { best = [x, y]; bestCost = cost; }
        }
        tag.style.transform = `translate3d(${best[0].toFixed(1)}px, ${best[1].toFixed(1)}px, 0)`;
      }
    }
    // ties pass under the faces, and the hovered person's ties come forward
    {
      // a face is clear of ties as soon as it is visible at all (not only once mostly in), out to its
      // ring plus a small gap: the same radius a tie's own end is trimmed to (faceR)
      const cuts: { x: number; y: number; r: number }[] = [];
      for (const p of list) {
        if (!p.onScreen) continue;
        if (asDots ? p.da * p.so > 0.04 : p.ta > 0.04) cuts.push({ x: p.sx, y: p.sy, r: asDots ? (dotPx(p) / 2) * 1.2 + 2 : (PORTRAIT_PX / 2) * (1 + p.lift * 0.35) + 3 });
      }
      // the "+N" chips and badges are clear too: a tie never runs across a count
      const boxes: { x: number; y: number; w: number; h: number }[] = [];
      for (const b of chipPool) {
        if (b.style.opacity === '0' || !b.textContent) continue;
        const m = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(b.style.transform);
        if (!m) continue;
        const w = b.textContent.length * 6.6 + 18, x = +m[1], y = +m[2];
        // a stack's chip hangs from its top left; a fan's is centred on its point
        boxes.push(b.dataset.last ? { x: x - 3, y: y - 3, w: w + 6, h: 26 } : { x: x - w / 2 - 3, y: y - 13, w: w + 6, h: 26 });
      }
      for (const b of badges.values()) {
        if (b.style.opacity === '0' || !b.textContent) continue;
        const m = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(b.style.transform);
        if (!m) continue;
        const w = b.textContent.length * 7 + 20, x = +m[1], y = +m[2];
        boxes.push({ x: x - w / 2 - 3, y: y - 15, w: w + 6, h: 30 });
      }
      arcs.cut(cuts, boxes);
      arcs.hot = rooms().hovered?.id ?? null;
      arcs.free = uiInsets ? { l: uiInsets.left, t: uiInsets.top, r: uiInsets.right, b: uiInsets.bottom } : { l: 0, t: 0, r: 0, b: 0 };
    }
    arcs.update(clock.now, project);
    // ties are crisp lines: no light flowing along them
    flow.write([]);
    if (netOn) drawHulls();
    if (glow) glow.render();
    else {
      if (performance.now() - glowSweptAt > 1000) stripGlow();
      renderer.render(scene, camera);
    }
  }

  const api: WorldApi = {
    activate() {
      setRenderer(draw);
      startLoop();
      setWorld(api);
      const w = window as unknown as { __rooms?: Record<string, unknown> };
      w.__rooms = { ...(w.__rooms ?? {}), world: api, backend, store: useRooms, camera: rig, cityLayer, renderer, camLog, scene, skyline, cityTiles, fps: fpsReport, draws: () => drawn, dots, flow, arcs, lowFx, markers, origin: () => origin, toLocal: (ll: { lat: number; lng: number }) => toLocal(origin, ll) };
    },
    flyTo(n) {
      // "show on map": just what was asked for. A person is a close-up on them; a door or a place is
      // it with the people there. You are not pulled into the frame (your tie runs off and fades).
      const g = rooms().graph;
      const refs: NodeRef[] = [n];
      if (g && n.kind !== 'person') for (const e of connectionsOf(g, n).slice(0, 30)) { const o = otherEnd(e, n); if (!g.meId || o.id !== g.meId) refs.push(o); }
      frameOnly(refs, 0); // the UI's reported insets keep it clear of the panels
    },
    flyHome,
    setCovered(covered) {
      if (stageUp) { stageUp = false; } // the UI's own call takes over from the watch
      setCovered(covered);
      if (covered) wasCovered = true;
      else if (wasCovered && !entered) entrance();
    },
    setViewMode,
    get viewMode() { return viewMode; },
    setInsets(ins) {
      uiInsets = ins ? { left: Math.max(0, ins.left ?? 0), right: Math.max(0, ins.right ?? 0), top: Math.max(0, ins.top ?? 0), bottom: Math.max(0, ins.bottom ?? 0) } : null;
      dockAt = 0;
    },
    setPaused(p) { pausedByUi = p; setPaused(p || inXr); },
    setPassTies(passes) {
      if (!passes) passTies = null;
      else {
        const rank = { brief: 1, talked: 2, 'hung out': 3 } as const;
        passTies = new Map();
        // the strongest pass with each person stands
        for (const p of passes) {
          if (!p || typeof p.personId !== 'string' || !(p.strength in rank)) continue;
          const was = passTies.get(p.personId);
          if (!was || rank[p.strength] > rank[was.strength]) passTies.set(p.personId, { strength: p.strength, eventId: p.eventId });
        }
      }
      layoutDirty = true;
    },
    highlightPerson(id, o) {
      personFocus = id ? { id, toViewer: o?.toViewer ?? 'orange', others: o?.others ?? 'grey' } : null;
      layoutDirty = true;
    },
    addPeople(ids) {
      // found again (a live run's arrivals): fly in from the panel and settle with a ripple
      let k = 0;
      for (const id of ids) {
        const p = sprites.get(id);
        if (!p) continue; // not on the map yet: it arrives the same way when it first shows
        if (p.born === -2) continue;
        if (dotsOn() && p.tda > 0.05) bear(p, k++); else p.born = -1;
      }
    },
    flyToCity(id, rightPx = rooms().answers.length ? 432 : 0, ev) {
      // where the venue stands: its city bead, else (one of your own events is a room, not a bead)
      // that room's pillar, else the listing's own coordinates
      let at: { x: number; z: number } | null = cityLayer.clusterOf(id)?.spot ?? null;
      if (!at && ev?.url) {
        const g = rooms().graph, k = urlKey(ev.url);
        const room = g && Object.values(g.events).find((x) => !!x.url && urlKey(x.url) === k);
        const m = room ? markers.get(room.id) : undefined;
        if (m) at = m.spot;
      }
      if (!at && ev && ev.lat != null && ev.lng != null) at = toLocal(origin, { lat: ev.lat, lng: ev.lng });
      if (!at) { camLog.push({ at: Math.round(performance.now()), why: `fly to venue: ${id} has no position`, kind: 'none', from: [0, 0, 0], to: [0, 0], distance: 0, tilt: 0 }); return; }
      if (cityView && !netOn) {
        // the venue itself, centred in the free area, close enough to read its streets
        camNote('fly to venue');
        fitCity([new THREE.Vector3(at.x, 0, at.z)], insets(rightPx), { minD: 3000, maxD: 8000 });
        return;
      }
      camNote('fly to venue');
      // the venue with you, from the home heading: never a blind close-up
      const p = new THREE.Vector3(at.x, 0, at.z);
      fit([new THREE.Vector3(0, PERSON_Y, 0), p, p.clone().setY(LABEL_Y + 20)], insets(rightPx), { heading: HOME_HEADING, tilt: 0.84, k: 5, minD: 1500, maxD: 4600 });
    },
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
    frame(nodes, rightPx = 0, mode = 'me') {
      answerFramedAt = performance.now();
      // what the answer is about, tight, without widening to you (a chain keeps its route)
      const g0 = rooms().graph;
      const only = nodes.filter((x) => !g0 || x.id !== g0.meId);
      const go = () => (mode === 'chain' ? frameNodes(nodes, rightPx, 4, false) : only.length ? frameOnly(only, rightPx) : frameNodes(nodes, rightPx, 4, true));
      go();
      // the answer's faces step out of their rooms as the highlight lands: frame again once they
      // have moved, unless the user has taken the camera meanwhile
      const at = performance.now();
      clock.after(1.2, () => { if (rig.touchedAt < at && rooms().answers.length) go(); });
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
      disposing = true;
      unsub(); unsubCity(); unTick(); ro.disconnect();
      cityLayer.dispose();
      gta.dispose();
      host.removeEventListener('pointerdown', onDown, { capture: true });
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('rooms:path', onPath);
      clearRenderer(draw);
      arcs.dispose();
      mapUi.dispose();
      window.clearInterval(stageWatch);
      rig.dispose();
      renderer.dispose();
      clearWorld(api);
    },
  };
  // every call from the UI that can change the picture wakes the map (reads such as screenOf do not:
  // a panel following a node every frame would keep it awake for ever)
  const reads = new Set(['pick', 'screenOf', 'viewBounds', 'onIdle', 'dispose']);
  for (const k of Object.keys(api) as (keyof WorldApi)[]) {
    const fn = api[k];
    if (typeof fn === 'function' && !reads.has(k)) (api as unknown as Record<string, unknown>)[k] = (...a: unknown[]) => { wake(); return (fn as (...x: unknown[]) => unknown).apply(api, a); };
  }
  stripGlow(); // the faces and ties were made after the first sweep
  // establishing shot: the city waits, high and still, behind the entry screen
  camNote('establishing shot');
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
