// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/**
 * People as one instanced sprite draw sampling the portrait atlas. Per-instance data is written every
 * frame from CPU springs (cheap for thousands), sorted far-to-near so the soft edges blend correctly.
 */
import * as THREE from 'three/webgpu';
import { float, Fn, If, instancedDynamicBufferAttribute, length, mix, smoothstep, texture, uniform, uv, vec2, vec3, vec4, Discard, max, floor, mod } from 'three/tsl';
import type { Atlas } from './atlas';
import { ACCENT } from './buildings';

export interface PersonSprite {
  id: string;
  /** the face on top of the stack this one is in (city map), for ties drawn once per stack */
  head?: string;
  /** StreetPass strength drawn on the face: 0 none, 1 brief, 2 talked, 3 hung out */
  pass?: number;
  tile: number;
  // spring state
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  tx: number; ty: number; tz: number;
  s: number; vs: number; ts: number; // scale
  a: number; ta: number; // alpha
  ring: number; // 0 plain, 1 known, 2 accent (selected / target), 3 me
  lift: number; // hover lift 0..1
  hidden: boolean; // being dragged: drawn by the DOM ghost instead
  // the city map's dot (dots.ts): alpha and its target, tier ring, pull-forward, arrival
  da: number; tda: number;
  tier: number;
  em: number; tem: number;
  /** arrival start (s); -1 not yet, -2 never (you) */
  born: number;
  bx: number; by: number; bz: number;
  /** eased spread offset on the city map (world m), so dots sharing a spot fan out */
  ox: number; oy: number; oz: number;
  /** shown in its stack (eased 0..1) and its place there (0 on top) */
  so: number; rank: number;
  /** arrival, 0..1 over about 250 ms: a short scale and fade when a face first appears */
  pop: number;
  /** a ghost: the person this is an older appearance of (the sprite's own id is "person~place") */
  of?: string;
  // screen cache for picking
  sx: number; sy: number; sz: number; onScreen: boolean;
}

export class PeopleLayer {
  readonly sprite: THREE.Sprite;
  readonly shadows: THREE.InstancedMesh;
  readonly pxScale = uniform(1); // world-to-pixel factor for sizeAttenuation=false sprites
  private posAttr: THREE.InstancedBufferAttribute;
  private dataAttr: THREE.InstancedBufferAttribute;
  private order: PersonSprite[] = [];
  private m4 = new THREE.Matrix4();
  readonly capacity: number;

  constructor(atlas: Atlas, capacity: number) {
    this.capacity = capacity;
    this.posAttr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.dataAttr = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.dataAttr.setUsage(THREE.DynamicDrawUsage);
    const iPos = instancedDynamicBufferAttribute(this.posAttr, 'vec4');
    const iData = instancedDynamicBufferAttribute(this.dataAttr, 'vec4');

    const mat = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, depthTest: false });
    mat.sizeAttenuation = false;
    mat.positionNode = iPos.xyz;
    // the quad is 1.36× the disc so the drop shadow fits inside it
    mat.scaleNode = vec2(iPos.w.mul(this.pxScale).mul(1.36));
    const cols = float(atlas.cols), rows = float(atlas.rows);
    mat.colorNode = Fn(() => {
      const p = uv().sub(0.5).mul(1.36); // disc radius 0.5 in these units
      const r = length(p).mul(2); // 0 at centre, 1 at disc edge
      const tile = iData.x, alpha = iData.y, ring = iData.z, lift = iData.w;
      // drop shadow below the disc, larger when lifted
      const sp = p.sub(vec2(0, float(-0.05).sub(lift.mul(0.05))));
      const sh = smoothstep(float(0.68), float(0.42), length(sp)).mul(0.22);
      const photoUV = p.add(0.5).clamp(0, 1);
      const col = mod(tile, cols), row = floor(tile.div(cols));
      const auv = vec2(col.add(photoUV.x).div(cols), row.add(float(1).sub(photoUV.y)).div(rows));
      const photo = texture(atlas.texture, auv).rgb;
      const disc = smoothstep(float(1), float(0.975), r);
      // rims: white for everyone; an accent ring when known (thin) or selected (thick); ink for me
      const accent = vec3(ACCENT.r, ACCENT.g, ACCENT.b);
      const ringCol = ring.greaterThan(2.5).select(vec3(0.09, 0.09, 0.1), accent);
      const ringStart = ring.greaterThan(1.5).select(float(0.8), float(0.88));
      const outerRing = smoothstep(ringStart, ringStart.add(0.025), r).mul(ring.greaterThan(0.5).select(float(1), float(0)));
      const rimMix = smoothstep(float(0.83), float(0.855), r);
      const face = mix(photo, vec3(1, 1, 1), rimMix);
      const withRing = mix(face, ringCol, outerRing);
      const a = disc.add(sh.mul(float(1).sub(disc)));
      const rgb = mix(vec3(0.12, 0.1, 0.08), withRing, disc.div(max(a, 0.001)));
      If(a.mul(alpha).lessThan(0.004), () => { Discard(); });
      return vec4(rgb, a.mul(alpha));
    })();
    this.sprite = new THREE.Sprite(mat);
    this.sprite.count = 0;
    this.sprite.frustumCulled = false;
    this.sprite.renderOrder = 10;

    // soft contact shadows on the ground, one per person
    const sgeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const smat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    const d = length(uv().sub(0.5)).mul(2);
    smat.colorNode = vec4(0.2, 0.17, 0.14, smoothstep(1, 0, d).pow(1.6).mul(0.28));
    this.shadows = new THREE.InstancedMesh(sgeo, smat, capacity);
    this.shadows.count = 0;
    this.shadows.frustumCulled = false;
    this.shadows.renderOrder = 1;
  }

  /** Write instance buffers, far to near. `sizePx` is the base portrait diameter. */
  write(list: PersonSprite[], camera: THREE.Camera, sizePx: number) {
    const cp = camera.position;
    const vis = this.order;
    vis.length = 0;
    for (const p of list) if (p.a > 0.003 && p.s > 0.01 && !p.hidden) vis.push(p);
    const dist = (p: PersonSprite) => (p.x - cp.x) ** 2 + (p.y - cp.y) ** 2 + (p.z - cp.z) ** 2;
    vis.sort((a, b) => dist(b) - dist(a) || a.lift - b.lift);
    const P = this.posAttr.array as Float32Array, D = this.dataAttr.array as Float32Array;
    const n = Math.min(vis.length, this.capacity);
    for (let i = 0; i < n; i++) {
      const p = vis[i];
      const size = sizePx * p.s * (p.ring === 3 ? 1.3 : 1) * (1 + p.lift * 0.35);
      P[i * 4] = p.x; P[i * 4 + 1] = p.y + p.lift * 6; P[i * 4 + 2] = p.z; P[i * 4 + 3] = size;
      D[i * 4] = p.tile; D[i * 4 + 1] = p.a; D[i * 4 + 2] = p.ring; D[i * 4 + 3] = p.lift;
      const sh = (10 + p.y * 0.25) * p.s;
      this.m4.makeScale(sh, 1, sh);
      this.m4.setPosition(p.x, 0.25, p.z);
      this.shadows.setMatrixAt(i, this.m4);
    }
    this.posAttr.clearUpdateRanges();
    this.dataAttr.clearUpdateRanges();
    this.posAttr.addUpdateRange(0, n * 4);
    this.dataAttr.addUpdateRange(0, n * 4);
    this.posAttr.needsUpdate = true;
    this.dataAttr.needsUpdate = true;
    this.sprite.count = n;
    this.shadows.count = n;
    this.shadows.instanceMatrix.needsUpdate = true;
  }
}
