// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/**
 * The lake and the sky, kept in the paper theme: pale water with slow wind ripples, a soft sheen
 * toward the horizon and a glint where the sun catches it; a sky that is the haze colour at the
 * horizon and a little cooler overhead. Both darken with `night`.
 */
import * as THREE from 'three/webgpu';
import { cameraPosition, color, cos, dot, float, length, max, mix, normalize, positionWorld, positionWorldDirection, pow, reflect, sin, smoothstep, time, uniform, vec2, vec3 } from 'three/tsl';
import { night } from './light';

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

/** The water's colour at this fragment, from a base colour (the map's water tone). */
export function waterColor(base: string) {
  const p = positionWorld.xz;
  const toCam = cameraPosition.sub(positionWorld);
  const dist = length(toCam);
  const v = normalize(toCam);
  // slope of the surface (dh/dx, dh/dz); small waves fade out with distance, before they alias
  let sx = float(0), sz = float(0);
  for (const [dx, dz, wl, sp] of WAVES) {
    const k = (Math.PI * 2) / wl;
    const amp = float(0.13).mul(smoothstep(float(wl * 90), float(wl * 18), dist));
    const ph = dot(p, vec2(dx, dz)).mul(k).sub(time.mul(sp * k));
    const c = cos(ph).mul(amp);
    sx = sx.add(c.mul(dx)); sz = sz.add(c.mul(dz));
  }
  const n = normalize(vec3(sx.negate(), 1, sz.negate()));
  // broad, slow patches of darker and lighter water (wind on the lake)
  const patch = sin(p.x.mul(0.0011).add(time.mul(0.02))).mul(sin(p.y.mul(0.0014).sub(time.mul(0.015)))).mul(0.5).add(0.5);
  let col = mix(color(base).mul(0.94), color(base).mul(1.03), patch);
  // ripples catch the light on their sun side
  col = col.mul(float(1).add(dot(vec2(sx.negate(), sz.negate()), sunDir.xz).mul(0.6)));
  // sheen toward the horizon: the sky's colour
  const fres = pow(float(1).sub(max(dot(n, v), 0)), 5).mul(0.85);
  col = mix(col, skyAt(float(0.08)), fres.clamp(0, 0.7));
  // the sun's glint, warm by day, faint and cool at night
  const r = reflect(sunDir.negate(), n);
  const spec = pow(max(dot(r, v), 0), 220).mul(0.55).add(pow(max(dot(r, v), 0), 24).mul(0.06));
  col = col.add(mix(color('#fff3e0'), color('#8ea2d8'), night).mul(spec).mul(float(1).sub(night.mul(0.7))));
  // night: deep blue-grey water
  return mix(col, color('#1b2432'), night.mul(0.85));
}

/** sky colour for a view direction's height y (0 at the horizon) */
function skyAt(y) {
  const t = smoothstep(float(0), float(0.55), y);
  const day = mix(color('#f4f2ee'), color('#e4e9ed'), t);
  const dusk = mix(color('#f3e3d3'), color('#c9d2e0'), t);
  const dark = mix(color('#2a3242'), color('#0d1320'), t);
  const nd = night;
  // night 0.45 is dusk, 1 is full night
  const a = smoothstep(float(0), float(0.45), nd), b = smoothstep(float(0.45), float(1), nd);
  return mix(mix(day, dusk, a), dark, b);
}

/** The sky: set as `scene.backgroundNode`. */
export const skyNode = () => skyAt(max(positionWorldDirection.y, 0));
/** The haze at the horizon, for the fog colour (CPU side, matching skyAt(0)). */
export function horizon(n: number, out: THREE.Color) {
  const day = new THREE.Color('#f4f2ee'), dusk = new THREE.Color('#f3e3d3'), dark = new THREE.Color('#2a3242');
  const ss = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  return out.copy(day).lerp(dusk, ss(0, 0.45, n)).lerp(dark, ss(0.45, 1, n));
}
