/**
 * Camera rig: MapControls for direct manipulation, plus spring-driven flights (critically damped,
 * interruptible: any user input cancels the flight and hands control straight back).
 */
import * as THREE from 'three/webgpu';
import { MapControls } from 'three/addons/controls/MapControls.js';

export interface Shot {
  target: THREE.Vector3;
  distance: number;
  /** polar angle from straight down, radians */
  tilt: number;
  /** azimuth, radians */
  heading: number;
}

/** the 2D pitch: straight down, a hair off so the controls keep a bearing */
export const FLAT_TILT = 0.0005;

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: MapControls;
  private flight: { to: Shot; k: number } | null = null;
  /** a timed move: eased over a fixed duration, then exactly still (the city view uses it) */
  private tween: { from: Shot; to: Shot; t: number; dur: number } | null = null;
  private vT = new THREE.Vector3();
  private vP = new THREE.Vector3();
  private idleCbs = new Set<() => void>();
  private moving = false;
  private still = 0;
  private lastPos = new THREE.Vector3();
  private lastTarget = new THREE.Vector3();

  constructor(dom: HTMLElement, aspect: number) {
    this.camera = new THREE.PerspectiveCamera(32, aspect, 4, 24000);
    this.controls = new MapControls(this.camera, dom);
    const c = this.controls;
    c.enableDamping = true;
    c.dampingFactor = 0.075;
    c.screenSpacePanning = false;
    c.maxPolarAngle = 1.22;
    c.minDistance = 120;
    c.maxDistance = 7000; // fit() never asks for more (a flight past it would never land)
    c.zoomToCursor = true;
    c.zoomSpeed = 2.6; // a mouse notch (100) is about 13%: five notches roughly halve the distance
    c.rotateSpeed = 0.5;
    // a gesture's tilt is measured from where it began: OrbitControls sends 'start' again when one finger of
    // two lifts, and that must not move the mark (or a two-finger tilt reads as no tilt and eases back)
    c.addEventListener('start', () => { this.flight = null; this.tween = null; this.touchedAt = performance.now(); this.everTouched = true; if (!this.active) { const c0 = this.current(); this.startTilt = c0.tilt; this.startHeading = c0.heading; } this.active = true; });
    // touch: two fingers moving together turn (sideways) and tilt (up and down), the pinch zooms. The
    // wheel's zoom speed would make a pinch zoom ~6x for a 2x spread; a pinch tracks the fingers 1:1.
    c.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
    dom.addEventListener('pointerdown', (e) => { c.zoomSpeed = e.pointerType === 'touch' ? 1 : 2.6; });
    dom.addEventListener('wheel', () => { c.zoomSpeed = 2.6; }, { passive: true });
    // a pitch the user set by hand is theirs: nothing eases it again until the view mode changes
    c.addEventListener('end', () => {
      this.active = false;
      const c1 = this.current();
      if (Math.abs(c1.tilt - this.startTilt) > 0.03) this.userTilted = true;
      // a right-drag, a modifier-drag or a two-finger turn through the controls: the map was turned
      const dh = Math.abs(Math.atan2(Math.sin(c1.heading - this.startHeading), Math.cos(c1.heading - this.startHeading)));
      if (dh > 0.05 && !this.turned) { this.turned = true; this.onTurned?.(); }
    });
    // double click: half the distance, toward the point under the cursor
    dom.addEventListener('dblclick', (e) => {
      const r = dom.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, this.camera);
      const hit = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
      const cur = this.current();
      if (!hit || hit.distanceTo(cur.target) > cur.distance * 6) return;
      this.touchedAt = performance.now(); this.everTouched = true;
      const d = Math.max(c.minDistance, cur.distance * 0.5);
      const k = d / cur.distance;
      this.glide({ target: hit.clone().lerp(cur.target, k), distance: d, tilt: cur.tilt, heading: cur.heading }, 0.45);
    });
    this.mountTurns(dom);
    // the user's own move, logged where it ends (its inertia is still to come, so where it heads is not known)
    c.addEventListener('end', () => this.onWrite?.('user', this.current()));
    this.set({ target: new THREE.Vector3(0, 0, 0), distance: 3400, tilt: 0.5, heading: 0 });
  }

  /** a hand moved the camera outside the controls' own gestures (a twist, a key, the compass): flights yield */
  private handled() {
    this.flight = null; this.tween = null;
    this.touchedAt = performance.now(); this.everTouched = true;
  }
  /** first time the map was turned by hand (the controls' hint fades for good) */
  onTurned?: () => void;
  private turned = false;
  /** Turn the map by `rad` (positive: the map turns clockwise) and tilt by `tilt`, through the controls' damping (light inertia). */
  turn(rad: number, tilt = 0) {
    if (!rad && !tilt) return;
    this.handled();
    const c = this.controls;
    if (rad) c.rotateLeft(-rad);
    if (tilt && !this.flat) { c.rotateUp(-tilt); this.userTilted = true; }
    if (!this.turned) { this.turned = true; this.onTurned?.(); }
  }

  /**
   * Every way to turn the map that does not need to be taught: Safari's trackpad twist (gesture events,
   * which also carry its pinch: Safari sends no ctrl+wheel), two fingers twisting on a touch screen,
   * right-drag or ctrl / alt / shift + left-drag (the controls do right, ctrl, shift; alt is added), and
   * Q / E or the left and right arrows. The compass drag lives with the controls (mapcontrols.ts).
   */
  private mountTurns(dom: HTMLElement) {
    const c = this.controls;
    // Safari (macOS trackpad, iOS): rotation in degrees and scale, both from the gesture's start
    let gr = 0, gs = 1;
    const gStart = (e: Event) => { e.preventDefault(); const g = e as unknown as { rotation: number; scale: number }; gr = g.rotation ?? 0; gs = g.scale ?? 1; };
    const gChange = (e: Event) => {
      e.preventDefault();
      const g = e as unknown as { rotation: number; scale: number; clientX: number; clientY: number };
      // a touch screen's pointers already pinch and turn through the controls; this is the trackpad
      if (this.touches.size >= 2) { gr = g.rotation; gs = g.scale; return; }
      const dr = (g.rotation ?? 0) - gr, ds = (g.scale ?? 1) / (gs || 1);
      gr = g.rotation ?? 0; gs = g.scale ?? 1;
      if (Math.abs(dr) > 0.05) this.turn((dr * Math.PI) / 180);
      if (Math.abs(ds - 1) > 0.002) {
        this.handled();
        const ctl = c as unknown as { _updateZoomParameters?: (x: number, y: number) => void };
        ctl._updateZoomParameters?.(g.clientX ?? dom.clientWidth / 2, g.clientY ?? dom.clientHeight / 2);
        if (ds > 1) c.dollyOut(ds); else c.dollyIn(1 / ds);
      }
    };
    dom.addEventListener('gesturestart', gStart as EventListener);
    dom.addEventListener('gesturechange', gChange as EventListener);
    dom.addEventListener('gestureend', ((e: Event) => e.preventDefault()) as EventListener);
    // touch: the angle between two fingers turns the map (the controls pinch, pan-turn and tilt)
    let twist: number | null = null;
    const ang = () => { const [a, b] = [...this.touches.values()]; return Math.atan2(b.y - a.y, b.x - a.x); };
    dom.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') { this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY }); twist = this.touches.size === 2 ? ang() : null; }
      // alt + left-drag turns, as ctrl / shift + left-drag and right-drag already do
      if (e.pointerType === 'mouse' && e.button === 0 && e.altKey) { c.mouseButtons.LEFT = THREE.MOUSE.ROTATE; this.altDrag = true; }
    }, { capture: true });
    const up = (e: PointerEvent) => {
      this.touches.delete(e.pointerId);
      twist = this.touches.size === 2 ? ang() : null;
      if (this.altDrag) { this.altDrag = false; c.mouseButtons.LEFT = THREE.MOUSE.PAN; }
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    dom.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'touch' || !this.touches.has(e.pointerId)) return;
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size !== 2 || twist == null) return;
      const a = ang();
      let d = a - twist;
      if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
      twist = a;
      // a small dead zone: a pinch is never read as a turn
      if (Math.abs(d) > 0.002) this.turn(d);
    });
    // keys: Q / E and left / right turn, shift + up / down tilt; never while typing
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      // a dialog over the map (How it works, sign-up) owns the keys
      if (document.querySelector('[aria-modal="true"]')) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest?.('[role="listbox"],[role="menu"],[role="slider"]'))) return;
      const step = Math.PI / 16;
      const k = e.key;
      if (k === 'q' || k === 'Q' || k === 'ArrowLeft') this.turn(-step);
      else if (k === 'e' || k === 'E' || k === 'ArrowRight') this.turn(step);
      else if (e.shiftKey && k === 'ArrowUp') this.turn(0, 0.08);
      else if (e.shiftKey && k === 'ArrowDown') this.turn(0, -0.08);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    this.offTurns = () => { window.removeEventListener('keydown', onKey); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
  }
  private touches = new Map<number, { x: number; y: number }>();
  private altDrag = false;
  private offTurns = () => {};

  static position(s: Shot, out = new THREE.Vector3()) {
    const r = s.distance;
    return out.set(
      s.target.x + r * Math.sin(s.tilt) * Math.sin(s.heading),
      s.target.y + r * Math.cos(s.tilt),
      s.target.z + r * Math.sin(s.tilt) * Math.cos(s.heading),
    );
  }

  /**
   * Every write to the camera that is not the user's hand: `set`, `fly`, `glide`, `stop`, and a
   * per-frame clamp of the controls that moved it, with the shot it writes (a move's destination).
   */
  onWrite?: (kind: 'set' | 'fly' | 'glide' | 'stop' | 'clamp' | 'user', shot: Shot) => void;
  private clampLogAt = 0;

  /** last time the user moved the camera (ms) */
  touchedAt = 0;
  /** the user has moved the map at least once: the idle orbit is done for good */
  everTouched = false;
  /** the user tilted the map by hand */
  userTilted = false;
  private startTilt = 0;
  private startHeading = 0;
  /** a hand is on the map right now */
  active = false;
  /** radians per second of slow orbit when nothing else moves the camera; 0 for none */
  drift = 0;

  /** 2D: every move keeps the map straight down; its bearing changes only when a move asks (north up) */
  flat = false;
  private flatten<T extends Partial<Shot>>(s: T): T {
    if (!this.flat) return s;
    return { ...s, tilt: FLAT_TILT, heading: s.heading ?? this.current().heading };
  }

  set(s: Shot) {
    s = this.flatten(s);
    this.apply(s);
    this.onWrite?.('set', s);
  }

  /** Re-pitch around the look-at point, as if by hand but unlogged (the far-out pitch easing). */
  pitch(tilt: number) {
    const s = this.current();
    s.tilt = tilt;
    const damp = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.apply(s);
    this.controls.enableDamping = damp;
  }

  private apply(s: Shot) {
    this.controls.target.copy(s.target);
    CameraRig.position(s, this.camera.position);
    this.camera.lookAt(s.target);
    this.controls.update();
  }

  current(): Shot {
    const off = this.camera.position.clone().sub(this.controls.target);
    const distance = off.length();
    return { target: this.controls.target.clone(), distance, tilt: Math.acos(off.y / distance), heading: Math.atan2(off.x, off.z) };
  }

  /** Fly with a spring. `k` is stiffness: ~4 is a slow establishing move, ~12 is snappy. */
  fly(to: Partial<Shot>, k = 7) {
    to = this.flatten(to);
    const cur = this.current();
    // keep heading continuous so we never spin the long way round
    let heading = to.heading ?? cur.heading;
    while (heading - cur.heading > Math.PI) heading -= Math.PI * 2;
    while (heading - cur.heading < -Math.PI) heading += Math.PI * 2;
    this.tween = null;
    this.flight = { to: { target: to.target ?? cur.target, distance: to.distance ?? cur.distance, tilt: to.tilt ?? cur.tilt, heading }, k };
    this.onWrite?.('fly', this.flight.to);
  }

  /** Move to a shot over `dur` seconds (eased in and out), then hold perfectly still. */
  glide(to: Shot, dur = 1.4) {
    to = this.flatten(to);
    const from = this.current();
    let heading = to.heading;
    while (heading - from.heading > Math.PI) heading -= Math.PI * 2;
    while (heading - from.heading < -Math.PI) heading += Math.PI * 2;
    this.flight = null;
    this.vT.set(0, 0, 0); this.vP.set(0, 0, 0);
    this.tween = { from, to: { target: to.target.clone(), distance: to.distance, tilt: to.tilt, heading }, t: 0, dur };
    this.onWrite?.('glide', this.tween.to);
  }

  /** Drop any move in progress (and its velocity): the camera stands where it is. */
  stop() {
    const was = this.flying;
    this.flight = null; this.tween = null;
    this.vT.set(0, 0, 0); this.vP.set(0, 0, 0);
    if (was) this.onWrite?.('stop', this.current());
  }

  /** Where the camera is headed: the end of the current move, else where it stands. */
  destination(): Shot {
    const s = this.tween?.to ?? this.flight?.to;
    return s ? { target: s.target.clone(), distance: s.distance, tilt: s.tilt, heading: s.heading } : this.current();
  }

  get flying() {
    return !!this.flight || !!this.tween;
  }

  onIdle(cb: () => void) {
    this.idleCbs.add(cb);
    return () => this.idleCbs.delete(cb);
  }

  update(dt: number) {
    if (this.tween) {
      const tw = this.tween;
      tw.t = Math.min(tw.dur, tw.t + dt);
      const k = tw.t / tw.dur;
      const e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      const a = tw.from, b = tw.to;
      const s: Shot = {
        target: a.target.clone().lerp(b.target, e),
        // distance eases in log space, so a long zoom feels even
        distance: Math.exp(Math.log(a.distance) + (Math.log(b.distance) - Math.log(a.distance)) * e),
        tilt: a.tilt + (b.tilt - a.tilt) * e,
        heading: a.heading + (b.heading - a.heading) * e,
      };
      this.controls.autoRotate = false;
      this.controls.enableDamping = false; // no inertia left over once it lands
      this.apply(s);
      this.controls.enableDamping = true;
      if (k >= 1) this.tween = null;
    } else if (this.flight) {
      // the idle orbit must not keep turning under a flight, or the two settle in a tug of war and
      // the flight never lands
      this.controls.autoRotate = false;
      const { to, k } = this.flight;
      const c = 2 * Math.sqrt(k); // critical damping
      const target = this.controls.target;
      const want = CameraRig.position(to);
      const step = (cur: THREE.Vector3, v: THREE.Vector3, goal: THREE.Vector3) => {
        v.x += (k * (goal.x - cur.x) - c * v.x) * dt;
        v.y += (k * (goal.y - cur.y) - c * v.y) * dt;
        v.z += (k * (goal.z - cur.z) - c * v.z) * dt;
        cur.addScaledVector(v, dt);
      };
      // substep for stability at low frame rates
      const n = Math.max(1, Math.ceil(dt / (1 / 120)));
      dt /= n;
      for (let i = 0; i < n; i++) {
        step(target, this.vT, to.target);
        step(this.camera.position, this.vP, want);
      }
      this.camera.lookAt(target);
      if (target.distanceTo(to.target) < 0.5 && this.camera.position.distanceTo(want) < 0.8 && this.vP.length() < 1) {
        this.flight = null;
        this.vT.set(0, 0, 0);
        this.vP.set(0, 0, 0);
      }
      this.controls.update();
    } else {
      const idle = performance.now() - this.touchedAt > 6000;
      // no auto-rotation, ever: the map turns only by hand (drift is kept for callers, and ignored)
      void idle;
      this.controls.autoRotate = false;
      // MapControls: autoRotateSpeed 1 is one turn per 60 s
      this.controls.autoRotateSpeed = (this.drift * 60) / (Math.PI * 2);
      const before = this.onWrite && !this.controls.autoRotate && performance.now() - this.touchedAt > 1500 ? this.current() : null;
      this.controls.update(dt);
      // the controls' limits (tilt and distance bounds) moving a camera nobody is moving: log it
      if (before && performance.now() - this.clampLogAt > 500) {
        const now = this.current();
        if (Math.abs(now.tilt - before.tilt) > 0.005 || Math.abs(now.distance - before.distance) > before.distance * 0.01) { this.clampLogAt = performance.now(); this.onWrite?.('clamp', now); }
      }
    }
    // idle detection for explore-by-panning
    const moved = this.camera.position.distanceToSquared(this.lastPos) > 0.01 || this.controls.target.distanceToSquared(this.lastTarget) > 0.01;
    this.lastPos.copy(this.camera.position);
    this.lastTarget.copy(this.controls.target);
    if (moved) { this.moving = true; this.still = 0; }
    else if (this.moving) {
      this.still += dt;
      if (this.still > 0.6) { this.moving = false; this.idleCbs.forEach((f) => f()); }
    }
  }

  dispose() {
    this.offTurns();
    this.controls.dispose();
  }
}
