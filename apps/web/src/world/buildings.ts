// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/**
 * The city: every footprint extruded into one merged geometry. The ripple is a damped-spring wave
 * in the vertex stage: each building's height follows the step response of a spring that starts
 * when the wave front (uRipple, metres from the user) passes its centroid.
 */
import * as THREE from 'three/webgpu';
import { ShapeUtils, Vector2 } from 'three';
import { attribute, color, exp, float, Fn, mix, normalLocal, positionLocal, smoothstep, sin, cos, uniform, vec3, max } from 'three/tsl';
import type { Area } from './area';
import { facade, flatH, glass } from './light';

export const ripple = uniform(0); // wave front radius in metres
export const cityFade = uniform(0); // 0 = city fully up, 1 = city sunk (network view)
/** 1: buildings shrink into the haze at the rim; 0: they stand to the rim (the skyline carries on past it) */
export const rim = uniform(1);
export const ACCENT = new THREE.Color('#d4552a');

/** Damped spring step response, s in "wave widths" since the front passed. */
export const growAt = Fn(([d]: [THREE.Node]) => {
  const s = max(ripple.sub(d).div(90), 0);
  const k = exp(s.mul(-4.2)).mul(cos(s.mul(7)).add(sin(s.mul(7)).mul(0.6)));
  return float(1).sub(k).mul(s.greaterThan(0).select(1, 0));
});

/** `mark`: a point (local metres) whose building is tinted, e.g. Stan HQ */
export function buildCity(area: Area, radius: number, mark?: { x: number; z: number }): THREE.Mesh {
  const pos: number[] = [], nor: number[] = [], dist: number[] = [], seed: number[] = [], hi: number[] = [], tops: number[] = [];
  let marked = 0, curTop = 0;
  const push = (x: number, y: number, z: number, nx: number, ny: number, nz: number, d: number, s: number) => {
    pos.push(x, y, z); nor.push(nx, ny, nz); dist.push(d); seed.push(s); hi.push(marked); tops.push(curTop);
  };
  const contains = (r: Float32Array, p: { x: number; z: number }) => {
    let c = false;
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) if ((r[i + 1] > p.z) !== (r[j + 1] > p.z) && p.x < ((r[j] - r[i]) * (p.z - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) c = !c;
    return c;
  };
  for (const b of area.buildings) {
    marked = mark && contains(b.ring, mark) ? 1 : 0;
    const r = b.ring, n = r.length / 2;
    if (n < 3) continue;
    let cx = 0, cz = 0, signed = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      cx += r[i * 2]; cz += r[i * 2 + 1];
      signed += r[i * 2] * r[j * 2 + 1] - r[j * 2] * r[i * 2 + 1];
    }
    cx /= n; cz /= n;
    const d = Math.hypot(cx, cz);
    if (d > radius) continue;
    const s = (Math.sin(cx * 12.9898 + cz * 78.233) * 43758.5453) % 1;
    const ccw = signed > 0; // counter-clockwise in the (x, z) plane
    const top = b.h, bot = b.base;
    curTop = top;
    // walls
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = r[i * 2], az = r[i * 2 + 1], bx = r[j * 2], bz = r[j * 2 + 1];
      let nx = bz - az, nz = -(bx - ax);
      const l = Math.hypot(nx, nz) || 1;
      nx /= l; nz /= l;
      if (!ccw) { nx = -nx; nz = -nz; }
      const quad = [[ax, bot, az], [bx, bot, bz], [bx, top, bz], [ax, bot, az], [bx, top, bz], [ax, top, az]];
      if (ccw) quad.reverse(); // front faces wind counter-clockwise seen from outside
      for (const [x, y, z] of quad) push(x, y, z, nx, 0, nz, d, s);
    }
    // roof
    const contour: Vector2[] = [];
    for (let i = 0; i < n; i++) contour.push(new Vector2(r[i * 2], r[i * 2 + 1]));
    let tris: number[][] = [];
    try {
      tris = ShapeUtils.triangulateShape(contour, []);
    } catch {
      continue;
    }
    for (const t of tris) {
      // the roof must wind counter-clockwise seen from +y
      const [a, bb, c] = t.map((k) => contour[k]);
      const cross = (bb.x - a.x) * (c.y - a.y) - (bb.y - a.y) * (c.x - a.x);
      const order = cross < 0 ? [a, bb, c] : [a, c, bb];
      for (const v of order) push(v.x, top, v.y, 0, 1, 0, d, s);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aDist', new THREE.Float32BufferAttribute(dist, 1));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
  g.setAttribute('aHi', new THREE.Float32BufferAttribute(hi, 1));
  g.setAttribute('aTop', new THREE.Float32BufferAttribute(tops, 1));
  g.computeBoundingSphere();

  const mat = new THREE.MeshLambertNodeMaterial();
  const d = attribute<'float'>('aDist', 'float');
  const sd = attribute<'float'>('aSeed', 'float');
  const edge = mix(float(1), smoothstep(float(radius), float(radius * 0.72), d), rim); // buildings shrink into the haze at the rim
  const grow = max(growAt(d), 0.05).mul(edge).mul(float(1).sub(cityFade.mul(0.92))).mul(flatH());
  mat.positionNode = vec3(positionLocal.x, positionLocal.y.mul(grow), positionLocal.z);
  // the building's height: its roof is the highest point of its own vertices, carried as aTop
  const base = facade(positionLocal.y.mul(grow), attribute<'float'>('aTop', 'float').mul(grow), normalLocal, sd);
  const ao = float(1);
  // a faint accent glow rides the wave front
  const front = exp(ripple.sub(d).div(26).pow(2).negate()).mul(ripple.lessThan(radius * 1.2).select(1, 0));
  // the marked building (Stan HQ) wears a warm tint of the accent
  const tint = mix(base, mix(base, vec3(ACCENT.r, ACCENT.g, ACCENT.b), 0.32), attribute<'float'>('aHi', 'float'));
  mat.colorNode = mix(tint.mul(ao).mul(glass(positionLocal.y.mul(grow), normalLocal, attribute<'float'>('aTop', 'float').mul(grow))), vec3(ACCENT.r, ACCENT.g, ACCENT.b), front.mul(0.35));
  const mesh = new THREE.Mesh(g, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}
