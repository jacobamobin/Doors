// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/** Ground plane: paper-coloured land, soft water and parks from the OSM mask, haze at the rim. */
import * as THREE from 'three/webgpu';
import { color, float, length, mix, positionWorld, smoothstep, texture } from 'three/tsl';
import { waterColor } from './water';

export const GROUND = new THREE.Color('#f4f2ee');

export function buildGround(mask: HTMLCanvasElement | null, extent: number): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(12000, 12000).rotateX(-Math.PI / 2);
  const mat = new THREE.MeshLambertNodeMaterial();
  const p = positionWorld.xz;
  const r = length(p);
  let land = color('#f2eee7') as unknown as THREE.Node;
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
    land = mix(land, color('#dde7d0'), park.mul(0.8));
    land = mix(land, waterColor('#dbe4e8'), water);
  }
  // no ripple ring, radar sweep or pulsing rings: the ground is still paper, hazing to the background
  // colour past the city edge
  const col = mix(land, color(GROUND), smoothstep(float(extent * 0.78), float(extent * 1.6), r));
  mat.colorNode = col;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.renderOrder = -1;
  return mesh;
}
