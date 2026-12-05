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

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: MapControls;
  private flight: { to: Shot; k: number } | null = null;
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
    c.zoomSpeed = 0.9;
    c.rotateSpeed = 0.5;
    c.addEventListener('start', () => { this.flight = null; this.touchedAt = performance.now(); });
    this.set({ target: new THREE.Vector3(0, 0, 0), distance: 3400, tilt: 0.5, heading: 0 });
  }

  static position(s: Shot, out = new THREE.Vector3()) {
    const r = s.distance;
    return out.set(
      s.target.x + r * Math.sin(s.tilt) * Math.sin(s.heading),
      s.target.y + r * Math.cos(s.tilt),
      s.target.z + r * Math.sin(s.tilt) * Math.cos(s.heading),
    );
  }

  /** last time the user moved the camera (ms) */
  touchedAt = 0;
  /** radians per second of slow orbit when nothing else moves the camera; 0 for none */
  drift = 0;

  set(s: Shot) {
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
    const cur = this.current();
    // keep heading continuous so we never spin the long way round
    let heading = to.heading ?? cur.heading;
    while (heading - cur.heading > Math.PI) heading -= Math.PI * 2;
    while (heading - cur.heading < -Math.PI) heading += Math.PI * 2;
    this.flight = { to: { target: to.target ?? cur.target, distance: to.distance ?? cur.distance, tilt: to.tilt ?? cur.tilt, heading }, k };
  }

  get flying() {
    return !!this.flight;
  }

  onIdle(cb: () => void) {
    this.idleCbs.add(cb);
    return () => this.idleCbs.delete(cb);
  }

  update(dt: number) {
    if (this.flight) {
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
      this.controls.autoRotate = this.drift !== 0 && idle;
      // MapControls: autoRotateSpeed 1 is one turn per 60 s
      this.controls.autoRotateSpeed = (this.drift * 60) / (Math.PI * 2);
      this.controls.update(dt);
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
    this.controls.dispose();
  }
}
