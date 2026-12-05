// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/** Ground plane: paper-coloured land, soft water and parks from the OSM mask, the ripple ring, haze at the rim. */
import * as THREE from 'three/webgpu';
import { atan, color, exp, float, fract, length, mix, positionWorld, smoothstep, texture, uniform, sin, time } from 'three/tsl';
import { ripple, ACCENT } from './buildings';

export const GROUND = new THREE.Color('#f4f2ee');
export const rippleAmt = uniform(1);
/** 0..1: the search sweep over the city while the world builds */
export const scan = uniform(0);

export function buildGround(mask: HTMLCanvasElement | null, extent: number): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(12000, 12000).rotateX(-Math.PI / 2);
  const mat = new THREE.MeshLambertNodeMaterial();
  const p = positionWorld.xz;
  const r = length(p);
  let land = color('#f1eee8') as unknown as THREE.Node;
  if (mask) {
    const tex = new THREE.CanvasTexture(mask);
    tex.flipY = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = 8;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    const uv = p.add(extent).div(extent * 2);
    const inside = uv.x.greaterThan(0).and(uv.x.lessThan(1)).and(uv.y.greaterThan(0)).and(uv.y.lessThan(1));
    const m = texture(tex, uv);
    const water = inside.select(m.r, float(0));
    const park = inside.select(m.g, float(0));
    const shimmer = sin(p.x.mul(0.05).add(p.y.mul(0.018)).add(time.mul(0.6))).mul(0.006);
    land = mix(land, color('#e6eadd'), park.mul(0.75));
    land = mix(land, color('#dbe4e8').add(shimmer), water);
  }
  // the ripple: a crisp accent ring with a soft trailing glow
  const ring = exp(r.sub(ripple).div(5).pow(2).negate());
  const trail = exp(r.sub(ripple).add(40).div(46).pow(2).negate()).mul(0.22);
  const fade = smoothstep(float(extent * 1.1), float(0), ripple).mul(rippleAmt).mul(ripple.greaterThan(1).select(float(1), float(0)));
  let col = mix(land, color(ACCENT), ring.mul(0.75).add(trail).mul(fade).clamp(0, 1));
  // the search: a radar sweep turning round the user and soft rings pulsing outwards
  const ang = atan(p.y, p.x).add(Math.PI).div(Math.PI * 2);
  const lag = fract(time.mul(0.16).sub(ang));
  const near = smoothstep(float(1500), float(60), r);
  const sweep = exp(lag.mul(-9)).mul(0.22).add(exp(lag.mul(-120)).mul(0.25)).mul(near);
  const ph = fract(time.mul(0.42));
  const pulse = exp(r.sub(ph.mul(1500)).div(10).pow(2).negate()).mul(float(1).sub(ph)).mul(0.45);
  col = mix(col, color(ACCENT), sweep.add(pulse).mul(scan).clamp(0, 0.6));
  // haze to the background colour past the city edge
  col = mix(col, color(GROUND), smoothstep(float(extent * 0.78), float(extent * 1.6), r));
  mat.colorNode = col;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.renderOrder = -1;
  return mesh;
}
