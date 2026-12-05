// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/**
 * People on the city map as dots: one instanced, screen-sized sprite per person, coloured by their
 * portrait (dotcolor.ts), whatever the count. Tier is the ring: a solid ink ring for people you know,
 * a dashed one for one hop, none for outside; your own dot is larger and breathes.
 *
 * Buildings never hide a dot. Two draws share the instance buffers: an x-ray pass with no depth test
 * at reduced opacity, then the depth-tested pass at full strength, so a dot behind a tower shows as a
 * ghost and one in the open as itself. The depth-tested sprite is moved along its view ray toward the
 * camera by its own radius, so the ground never clips its lower half (its place on screen is unchanged).
 *
 * Arrival: a dot travels from `src` (the panel's edge, where the agents work) along a lifted arc to its
 * place, then settles with a ripple. All of it runs in the vertex and fragment shaders off one clock.
 */
import * as THREE from 'three/webgpu';
import { abs, atan, cameraPosition, clamp, float, fract, Fn, If, Discard, instancedDynamicBufferAttribute, length, max, mix, mrt, sin, smoothstep, step, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';

export interface DotIn {
  x: number; y: number; z: number;
  /** diameter in px */
  size: number;
  /** linear colour */
  r: number; g: number; b: number;
  a: number;
  /** 0 outside, 1 one hop, 2 known, 3 you */
  tier: number;
  /** 0..1: pulled forward (selection) */
  emph: number;
  /** arrival start (s, on the dots' clock); < 0 none */
  born: number;
  bx: number; by: number; bz: number;
}

/** quad side over dot diameter: room for the halo and the ripple */
const Q = 5;
const TRAVEL = 1.15, RIPPLE = 1.0;

export class DotLayer {
  readonly xray: THREE.Sprite;
  readonly solid: THREE.Sprite;
  /** world size of one pixel at distance 1 */
  readonly pxScale = uniform(1);
  /** seconds, the clock `born` is on */
  readonly now = uniform(0);
  readonly capacity: number;
  private pos: THREE.InstancedBufferAttribute;
  private col: THREE.InstancedBufferAttribute;
  private dat: THREE.InstancedBufferAttribute;
  private src: THREE.InstancedBufferAttribute;
  private order: DotIn[] = [];

  constructor(capacity: number) {
    this.capacity = capacity;
    const mk = () => { const a = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4); a.setUsage(THREE.DynamicDrawUsage); return a; };
    this.pos = mk(); this.col = mk(); this.dat = mk(); this.src = mk();
    const iPos = instancedDynamicBufferAttribute(this.pos, 'vec4');
    const iCol = instancedDynamicBufferAttribute(this.col, 'vec4');
    const iDat = instancedDynamicBufferAttribute(this.dat, 'vec4');
    const iSrc = instancedDynamicBufferAttribute(this.src, 'vec4');
    const now = this.now, pxScale = this.pxScale;

    const age = now.sub(iDat.z);
    const born = step(0, iDat.z);
    // 0..1 along the flight (1 when never born: it is simply there)
    const tr = mix(float(1), clamp(age.div(TRAVEL), 0, 1), born);
    const e = tr.mul(tr).mul(float(3).sub(tr.mul(2))); // smoothstep ease
    const rip = clamp(age.sub(TRAVEL).div(RIPPLE), 0, 1).mul(born);
    const ripOn = step(TRAVEL, age).mul(step(age, TRAVEL + RIPPLE)).mul(born);
    const flying = float(1).sub(step(1, tr));
    const hidden = born.mul(step(age, 0)); // born in the future: not yet
    const isMe = step(2.5, iDat.x);
    const breathe = float(1).add(sin(now.mul(1.7)).mul(0.07).mul(isMe));
    const size = iPos.w.mul(breathe).mul(float(1).add(flying.mul(0.35)));

    const centre = Fn(() => {
      const tgt = iPos.xyz, s = iSrc.xyz;
      const span = length(tgt.sub(s));
      const mid = s.add(tgt).mul(0.5).add(vec3(0, span.mul(0.32), 0));
      const u = float(1).sub(e);
      const p = s.mul(u.mul(u)).add(mid.mul(u.mul(e).mul(2))).add(tgt.mul(e.mul(e)));
      return mix(tgt, p, born.mul(flying));
    })();
    const toward = (k) => cameraPosition.add(centre.sub(cameraPosition).mul(float(1).sub(pxScale.mul(size).mul(k))));

    const colour = Fn(([fade]) => {
      const q = uv().sub(0.5).mul(2 * Q); // dot edge at |q| = 1
      const r = length(q);
      const c = iCol.rgb;
      const tier = iDat.x, emph = iDat.y;
      // halo: soft, in the dot's own colour; wider when pulled forward or in flight
      const haloW = float(0.9).add(emph.mul(0.9)).add(flying.mul(1.4));
      const halo = smoothstep(haloW.add(1), float(0.9), r).pow(2).mul(float(0.32).add(emph.mul(0.25)).add(flying.mul(0.4)));
      // ripple on landing
      const rr = float(1.1).add(rip.mul(3.4));
      const ripple = smoothstep(0.32, 0, abs(r.sub(rr))).mul(float(1).sub(rip)).mul(0.75).mul(ripOn);
      // tier ring just outside the disc: solid (known, you), dashed (one hop), none (outside)
      const ang = atan(q.y, q.x);
      const dash = step(0.45, fract(ang.mul(7 / Math.PI)));
      const ringOn = step(1.5, tier).add(step(0.5, tier).mul(float(1).sub(step(1.5, tier))).mul(dash));
      const rw = mix(float(0.3), float(0.42), isMe);
      const ring = smoothstep(1.0, 1.06, r).mul(smoothstep(rw.add(1.06), rw.add(1.0), r)).mul(ringOn);
      // the disc: a white rim round the colour
      const disc = smoothstep(1.0, 0.9, r);
      const body = smoothstep(0.8, 0.72, r);
      const ink = vec3(0.09, 0.08, 0.075);
      const inner = mix(vec3(1, 1, 1), c, body);
      let rgb = c;
      let a = max(halo, ripple);
      rgb = mix(rgb, ink, ring);
      a = max(a, ring);
      rgb = mix(rgb, inner, disc);
      a = max(a, disc);
      const alpha = a.mul(iCol.a).mul(fade).mul(float(1).sub(hidden));
      If(alpha.lessThan(0.004), () => { Discard(); });
      return vec4(rgb, alpha);
    });
    const glowOut = Fn(() => {
      const q = uv().sub(0.5).mul(2 * Q);
      const r = length(q);
      const k = smoothstep(1.6, 0.6, r).mul(iDat.y.mul(0.35).add(flying.mul(0.9)).add(step(2.5, iDat.x).mul(0.12))).mul(iCol.a);
      return vec4(iCol.rgb.mul(k), 1);
    });

    const make = (xray: boolean) => {
      const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, depthTest: !xray });
      m.sizeAttenuation = false;
      m.positionNode = xray ? centre : toward(0.7);
      m.scaleNode = vec2(size.mul(pxScale).mul(Q));
      m.colorNode = colour(float(xray ? 0.38 : 1));
      if (!xray) m.mrtNode = mrt({ emissive: glowOut() });
      const s = new THREE.Sprite(m);
      s.count = 0;
      s.frustumCulled = false;
      s.renderOrder = xray ? 11 : 12;
      return s;
    };
    this.xray = make(true);
    this.solid = make(false);
  }

  /** Write the instance buffers, far to near. */
  write(list: DotIn[], camera: THREE.Camera) {
    const cp = camera.position;
    const vis = this.order;
    vis.length = 0;
    for (const d of list) if (d.a > 0.003) vis.push(d);
    const dist = (d: DotIn) => (d.x - cp.x) ** 2 + (d.y - cp.y) ** 2 + (d.z - cp.z) ** 2;
    vis.sort((a, b) => dist(b) - dist(a) || a.emph - b.emph);
    const n = Math.min(vis.length, this.capacity);
    const P = this.pos.array as Float32Array, C = this.col.array as Float32Array, D = this.dat.array as Float32Array, S = this.src.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const d = vis[i], o = i * 4;
      P[o] = d.x; P[o + 1] = d.y; P[o + 2] = d.z; P[o + 3] = d.size;
      C[o] = d.r; C[o + 1] = d.g; C[o + 2] = d.b; C[o + 3] = d.a;
      D[o] = d.tier; D[o + 1] = d.emph; D[o + 2] = d.born; D[o + 3] = 0;
      S[o] = d.bx; S[o + 1] = d.by; S[o + 2] = d.bz; S[o + 3] = 0;
    }
    for (const a of [this.pos, this.col, this.dat, this.src]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
    this.xray.count = this.solid.count = n;
  }
}
