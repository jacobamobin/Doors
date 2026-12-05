// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/**
 * The lake and the sky in soft daylight. The water: a calm blue that mirrors the sky by Fresnel (the
 * further off you look, the more sky), gentle wind ripples and finer chop close in, broad slow patches,
 * and a soft glint where the sun catches it. The sky: a pale haze at the horizon rising to a clear,
 * light blue overhead, the haze a touch warmer toward the sun.
 */
import * as THREE from 'three/webgpu';
import { cameraPosition, color, cos, dot, float, length, max, mix, normalize, positionWorld, positionWorldDirection, pow, reflect, sin, smoothstep, time, uniform, vec2, vec3 } from 'three/tsl';

/** towards the sun (normalised), set by the renderer */
export const sunDir = uniform(new THREE.Vector3(-0.45, 0.8, 0.35).normalize());

/** gentle waves: a handful of travelling sines with their slope, wavelengths 14–160 m */
const WAVES: [number, number, number, number][] = [
  // dir x, dir z, wavelength m, speed m/s
  [0.8, 0.6, 160, 3.2],
  [-0.35, 0.94, 70, 2.1],
  [0.97, -0.24, 34, 1.5],
  [0.2, -0.98, 19, 1.1],
  [-0.7, -0.71, 14, 0.9],
];
/** finer chop, seen only close in */
const CHOP: [number, number, number, number][] = [
  [0.55, -0.83, 8.3, 0.75],
  [-0.92, 0.39, 5.1, 0.6],
  [0.31, 0.95, 3.3, 0.5],
];

/** The water's colour at this fragment, from a base colour (the map's water tone). */
export function waterColor(base: string) {
  const p = positionWorld.xz;
  const toCam = cameraPosition.sub(positionWorld);
  const dist = length(toCam);
  const v = normalize(toCam);
  // slope of the surface (dh/dx, dh/dz): the swell plus finer chop close in, each band fading out
  // with distance before it aliases; directions spread so no two bands lock into a grid
  let sx = float(0), sz = float(0);
  for (const [dx, dz, wl, sp] of [...WAVES, ...CHOP]) {
    const k = (Math.PI * 2) / wl;
    const amp = float(wl < 12 ? 0.22 : 0.13).mul(smoothstep(float(wl * 70), float(wl * 14), dist));
    const ph = dot(p, vec2(dx, dz)).mul(k).sub(time.mul(sp * k)).add(sin(dot(p, vec2(dz, -dx)).mul(k * 0.37)).mul(0.9));
    const c = cos(ph).mul(amp);
    sx = sx.add(c.mul(dx)); sz = sz.add(c.mul(dz));
  }
  const n = normalize(vec3(sx.negate(), 1, sz.negate()));
  const patch = sin(p.x.mul(0.0011).add(time.mul(0.02))).mul(sin(p.y.mul(0.0014).sub(time.mul(0.015)))).mul(0.5).add(0.5);
  const ndv = max(dot(n, v), 0);
  const r = reflect(sunDir.negate(), n);
  const rv = max(dot(r, v), 0);

  const refl = reflect(v.negate(), n);
  const fres = float(0.04).add(float(0.96).mul(pow(float(1).sub(ndv), 5)));
  // the body of the water: a calm blue, a little deeper where the wind patches darken it
  const body = mix(color('#c3d1d9'), color('#cdd9e0'), patch);
  let col = mix(body, skyDir(refl), fres.clamp(0, 0.85));
  // ripples catch the light on their sun side, softly
  col = col.mul(float(1).add(dot(vec2(sx.negate(), sz.negate()), sunDir.xz).mul(0.35)));
  col = col.add(color('#fff6e8').mul(pow(rv, 220).mul(0.12).add(pow(rv, 26).mul(0.04))));
  void base;
  return col;
}

/** The sky for a view direction: horizon haze rising to a clear light blue, warmer toward the sun. */
function skyDir(d) {
  const y = max(d.y, 0);
  const sunward = max(dot(normalize(vec2(d.x, d.z)), normalize(sunDir.xz)), 0);
  const haze = mix(color('#eef0f1'), color('#f6efe6'), pow(sunward, 3).mul(0.6));
  const up = mix(haze, color('#e2e8ed'), smoothstep(0.02, 0.22, y));
  return mix(up, color('#d2dde6'), smoothstep(0.22, 0.75, y));
}

/** The sky: set as `scene.backgroundNode`. */
export const skyNode = () => skyDir(positionWorldDirection);
/** The haze at the horizon, for the fog colour (CPU side). */
export function horizon(out: THREE.Color) {
  return out.set('#eceeef');
}
