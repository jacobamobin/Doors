// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/**
 * People on the city map as their faces: one instanced, screen-sized sprite per person sampling the
 * portrait atlas (initials on a neutral tint until the photo lands), whatever the count. A clean
 * white rim and a soft shadow; tier is the ring: solid orange for people you know, dashed orange for
 * one hop, a thin grey line for outside; your own face is larger with an ink ring.
 *
 * Buildings never hide a face: people are the point of the map, so faces draw over the city with no
 * depth test, sorted far to near among themselves. (`xray` is kept for callers but no longer drawn.)
 *
 * Arrival: a face travels from `src` (the panel's edge, where the agents work) along a lifted arc to
 * its place, then settles with a ripple. All of it runs in the shaders off one clock.
 */
import * as THREE from 'three/webgpu';
import { abs, atan, cameraPosition, clamp, dot, float, floor, fract, Fn, If, Discard, instancedDynamicBufferAttribute, length, max, mix, mod, mrt, sin, smoothstep, step, texture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';
import type { Atlas } from './atlas';
import { ACCENT } from './buildings';

export interface DotIn {
  x: number; y: number; z: number;
  /** 0..1 stepped back (not in the answer): a smaller, quieter face, still a face */
  dim?: number;
  /** diameter in px */
  size: number;
  /** portrait atlas tile */
  tile: number;
  a: number;
  /** 0 outside, 1 one hop, 2 known, 3 you */
  tier: number;
  /** StreetPass: 0 none, 1 brief, 2 talked, 3 hung out (an ink ring outside the tier ring, dashed when brief) */
  pass?: number;
  /** order within a stack: 0 on top */
  rank: number;
  /** 0..1: pulled forward (selection) */
  emph: number;
  /** arrival start (s, on the dots' clock); < 0 none */
  born: number;
  bx: number; by: number; bz: number;
}

/** quad side over dot diameter: room for the halo and the ripple */
const Q = 3.4;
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

  constructor(capacity: number, atlas: Atlas) {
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
    // you: one soft swell as you land, then still (nothing on the map breathes for ever)
    const breathe = float(1).add(sin(clamp(age.sub(TRAVEL), 0, 1.2).mul(Math.PI / 1.2)).mul(0.08).mul(isMe).mul(born));
    const size = iPos.w.mul(breathe).mul(float(1).add(flying.mul(0.15)));

    const centre = Fn(() => {
      const tgt = iPos.xyz, s = iSrc.xyz;
      const span = length(tgt.sub(s));
      const mid = s.add(tgt).mul(0.5).add(vec3(0, span.mul(0.32), 0));
      const u = float(1).sub(e);
      const p = s.mul(u.mul(u)).add(mid.mul(u.mul(e).mul(2))).add(tgt.mul(e.mul(e)));
      return mix(tgt, p, born.mul(flying));
    })();
    const toward = (k) => cameraPosition.add(centre.sub(cameraPosition).mul(float(1).sub(pxScale.mul(size).mul(k))));

    const cols = float(atlas.cols), rows = float(atlas.rows);
    const colour = Fn(([fade]) => {
      const q = uv().sub(0.5).mul(2 * Q); // face edge at |q| = 1
      const r = length(q);
      const tier = iDat.x, emph = iDat.y;
      // the photo, filling the disc
      const pu = q.mul(0.5).add(0.5).clamp(0, 1);
      const tile = iCol.x;
      const cx = mod(tile, cols), cy = floor(tile.div(cols));
      const photo = texture(atlas.texture, vec2(cx.add(pu.x).div(cols), cy.add(float(1).sub(pu.y)).div(rows))).rgb;
      const accent = vec3(ACCENT.r, ACCENT.g, ACCENT.b);
      // soft shadow under the face, a little below it
      const sh = smoothstep(1.35, 0.7, length(q.sub(vec2(0, -0.16)))).mul(0.2);
      // ripple on landing
      const rr = float(1.1).add(rip.mul(1.9));
      const ripple = smoothstep(0.22, 0, abs(r.sub(rr))).mul(float(1).sub(rip)).mul(0.8).mul(ripOn);
      // tier ring just outside the white rim: solid orange (known), dashed (one hop), thin grey
      // (outside), thick ink (you)
      const ang = atan(q.y, q.x);
      const dash = step(0.42, fract(ang.mul(8 / Math.PI)));
      const known = step(1.5, tier).mul(float(1).sub(isMe));
      const hop = step(0.5, tier).mul(float(1).sub(step(1.5, tier)));
      const out = float(1).sub(step(0.5, tier));
      const rw = isMe.mul(0.24).add(known.mul(0.15)).add(hop.mul(0.13)).add(out.mul(0.06));
      const ringA = known.add(hop.mul(dash)).add(out.mul(0.55)).add(isMe);
      const ring = smoothstep(0.99, 1.02, r).mul(smoothstep(rw.add(1.02), rw.add(0.99), r)).mul(ringA).mul(float(1).sub(iCol.y.mul(0.55)));
      const ringCol = isMe.greaterThan(0.5).select(accent, out.greaterThan(0.5).select(vec3(0.62, 0.6, 0.58), accent));
      // the face: photo inside a clean white rim
      const disc = smoothstep(1.0, 0.95, r);
      const inner = smoothstep(0.86, 0.82, r);
      // stepped back: the photo greys and lightens but stays a recognisable face; the ring quietens
      const dim = iCol.y;
      const grey = dot(photo, vec3(0.299, 0.587, 0.114));
      const quiet = mix(photo, mix(vec3(grey), vec3(1, 1, 1), 0.3), dim.mul(0.75));
      const face = mix(vec3(1, 1, 1), quiet, inner);
      // pulled forward: a soft accent glow behind the face
      const glowA = smoothstep(1.7, 1.0, r).mul(max(emph, isMe.mul(0.7))).mul(0.35); // you always carry a soft warm halo
      let rgb = mix(vec3(0.12, 0.1, 0.08), accent, glowA.div(max(sh.add(glowA), 0.001)));
      let a = max(sh, glowA);
      rgb = mix(rgb, accent, ripple.div(max(a.add(ripple), 0.001)));
      a = max(a, ripple);
      rgb = mix(rgb, ringCol, ring);
      a = max(a, ring);
      // StreetPass: an ink ring just outside the tier ring, as the tie is drawn (dashed brief, heavier longer)
      const pass = iDat.w;
      const pw = step(0.5, pass).mul(float(0.09).add(pass.mul(0.04)));
      const p0 = rw.add(1.08);
      const pdash = mix(dash, float(1), step(1.5, pass));
      const pring = smoothstep(p0.sub(0.03), p0, r).mul(smoothstep(p0.add(pw).add(0.03), p0.add(pw), r)).mul(pdash).mul(step(0.5, pass));
      rgb = mix(rgb, vec3(0.17, 0.157, 0.141), pring);
      a = max(a, pring);
      rgb = mix(rgb, face, disc);
      a = max(a, disc);
      const alpha = a.mul(iCol.w).mul(fade).mul(float(1).sub(hidden));
      If(alpha.lessThan(0.004), () => { Discard(); });
      return vec4(rgb, alpha);
    });
    const glowOut = Fn(() => {
      const q = uv().sub(0.5).mul(2 * Q);
      const k = smoothstep(1.5, 0.8, length(q)).mul(flying.mul(0.5)).mul(iCol.w);
      return vec4(vec3(ACCENT.r, ACCENT.g, ACCENT.b).mul(k), 1);
    });

    const make = (xray: boolean) => {
      const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, depthTest: false });
      m.sizeAttenuation = false;
      m.positionNode = xray ? centre : toward(0.7);
      m.scaleNode = vec2(size.mul(pxScale).mul(Q));
      m.colorNode = colour(float(xray ? 0.42 : 1));
      if (!xray) m.mrtNode = mrt({ emissive: glowOut() });
      const s = new THREE.Sprite(m);
      s.count = 0;
      s.frustumCulled = false;
      s.renderOrder = xray ? 11 : 12;
      if (xray) s.visible = false;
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
    // far to near; within a stack the top face is drawn last
    const dist = (d: DotIn) => ((d.x - cp.x) ** 2 + (d.y - cp.y) ** 2 + (d.z - cp.z) ** 2) * (1 + d.rank * 0.004);
    vis.sort((a, b) => dist(b) - dist(a) || a.emph - b.emph);
    const n = Math.min(vis.length, this.capacity);
    const P = this.pos.array as Float32Array, C = this.col.array as Float32Array, D = this.dat.array as Float32Array, S = this.src.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const d = vis[i], o = i * 4;
      P[o] = d.x; P[o + 1] = d.y; P[o + 2] = d.z; P[o + 3] = d.size;
      C[o] = d.tile; C[o + 1] = d.dim ?? 0; C[o + 2] = 0; C[o + 3] = d.a;
      D[o] = d.tier; D[o + 1] = d.emph; D[o + 2] = d.born; D[o + 3] = d.pass ?? 0;
      S[o] = d.bx; S[o + 1] = d.by; S[o + 2] = d.bz; S[o + 3] = 0;
    }
    for (const a of [this.pos, this.col, this.dat, this.src]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
    this.xray.count = this.solid.count = n;
  }
}
