// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/**
 * Ties as flowing light: along every arc that matters a comet of light runs from one end to the other,
 * warm neutral at a person turning to the accent at a door. A comet is TRAIL instanced sprites a step apart
 * on the same curve, shrinking and fading behind the head; the curve itself is evaluated in the vertex
 * shader off one clock, so the CPU writes each arc's three control points once a frame. Known ties run
 * brighter and thicker than one-hop ones. On the light map the light is drawn (a deeper core in a
 * soft glow), with only a touch of bloom.
 */
import * as THREE from 'three/webgpu';
import { clamp, float, fract, Fn, If, Discard, instancedDynamicBufferAttribute, length, min, mix, mrt, smoothstep, step, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';

export interface FlowIn {
  a: { x: number; y: number; z: number };
  c: { x: number; y: number; z: number };
  b: { x: number; y: number; z: number };
  /** linear colours of the two ends */
  ca: THREE.Color; cb: THREE.Color;
  /** 0..1 how strong the tie is: thickness and brightness */
  power: number;
  alpha: number;
  /** a stable number per arc, so comets do not march in step */
  seed: number;
}

const TRAIL = 9;
const STEP = 0.012;
const LAP = 3.4; // seconds per run: unhurried

export class FlowLayer {
  readonly sprite: THREE.Sprite;
  readonly pxScale = uniform(1);
  readonly now = uniform(0);
  private A: THREE.InstancedBufferAttribute;
  private C: THREE.InstancedBufferAttribute;
  private B: THREE.InstancedBufferAttribute;
  private KA: THREE.InstancedBufferAttribute;
  private KB: THREE.InstancedBufferAttribute;
  readonly capacity: number;

  constructor(arcs: number) {
    this.capacity = arcs * TRAIL;
    const mk = () => { const a = new THREE.InstancedBufferAttribute(new Float32Array(this.capacity * 4), 4); a.setUsage(THREE.DynamicDrawUsage); return a; };
    this.A = mk(); this.C = mk(); this.B = mk(); this.KA = mk(); this.KB = mk();
    const iA = instancedDynamicBufferAttribute(this.A, 'vec4'); // a.xyz, phase
    const iC = instancedDynamicBufferAttribute(this.C, 'vec4'); // control.xyz, power
    const iB = instancedDynamicBufferAttribute(this.B, 'vec4'); // b.xyz, trail index
    const iKA = instancedDynamicBufferAttribute(this.KA, 'vec4'); // colour a, alpha
    const iKB = instancedDynamicBufferAttribute(this.KB, 'vec4'); // colour b, 0
    const now = this.now;
    const j = iB.w;
    const t = fract(now.div(LAP).add(iA.w)).mul(1.25).sub(j.mul(STEP)); // a short rest off the end between runs
    const live = step(0, t).mul(step(t, 1));
    const s = clamp(t, 0, 1), u = float(1).sub(s);
    const p = iA.xyz.mul(u.mul(u)).add(iC.xyz.mul(u.mul(s).mul(2))).add(iB.xyz.mul(s.mul(s)));
    const power = iC.w;
    const tail = float(1).sub(j.div(TRAIL));
    // ease in and out at the ends, so the light leaves one dot and sinks into the other
    const ends = smoothstep(0, 0.08, s).mul(smoothstep(1, 0.9, s));
    const size = mix(float(7), float(13), power).mul(tail.mul(0.75).add(0.25));
    const col = mix(iKA.rgb, iKB.rgb, s);
    const a = iKA.w.mul(live).mul(ends).mul(tail.pow(1.4)).mul(mix(float(0.55), float(1), power));

    const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, depthTest: false });
    m.sizeAttenuation = false;
    m.positionNode = p;
    m.scaleNode = vec2(size.mul(this.pxScale).mul(3));
    m.colorNode = Fn(() => {
      const r = length(uv().sub(0.5)).mul(6); // core edge at 1
      // on a light ground light has to be drawn, not added: a deeper core inside a soft glow
      const core = smoothstep(1, 0.35, r);
      const glow = smoothstep(3, 0.6, r).pow(2).mul(0.45);
      const k = core.add(glow).mul(a);
      If(k.lessThan(0.004), () => { Discard(); });
      return vec4(mix(col, col.mul(0.72), core), min(k, 1));
    })();
    m.mrtNode = mrt({ emissive: Fn(() => {
      const r = length(uv().sub(0.5)).mul(6);
      return vec4(col.mul(smoothstep(1.6, 0.2, r).mul(a).mul(mix(float(0.15), float(0.35), power))), 1);
    })() });
    this.sprite = new THREE.Sprite(m);
    this.sprite.count = 0;
    this.sprite.frustumCulled = false;
    this.sprite.renderOrder = 13;
  }

  write(list: FlowIn[]) {
    const A = this.A.array as Float32Array, C = this.C.array as Float32Array, B = this.B.array as Float32Array, KA = this.KA.array as Float32Array, KB = this.KB.array as Float32Array;
    let n = 0;
    for (const f of list) {
      if (f.alpha < 0.01) continue;
      for (let j = 0; j < TRAIL && n < this.capacity; j++, n++) {
        const o = n * 4;
        A[o] = f.a.x; A[o + 1] = f.a.y; A[o + 2] = f.a.z; A[o + 3] = f.seed;
        C[o] = f.c.x; C[o + 1] = f.c.y; C[o + 2] = f.c.z; C[o + 3] = f.power;
        B[o] = f.b.x; B[o + 1] = f.b.y; B[o + 2] = f.b.z; B[o + 3] = j;
        KA[o] = f.ca.r; KA[o + 1] = f.ca.g; KA[o + 2] = f.ca.b; KA[o + 3] = f.alpha;
        KB[o] = f.cb.r; KB[o + 1] = f.cb.g; KB[o + 2] = f.cb.b; KB[o + 3] = 0;
      }
    }
    for (const a of [this.A, this.C, this.B, this.KA, this.KB]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
    this.sprite.count = n;
  }
}
