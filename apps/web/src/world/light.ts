// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/**
 * Time of day shared by every material: `night` is 0 by day, 0.45 at dusk, 1 at night
 * (`?tod=dusk|night`). Lit materials darken through the lights; unlit ground layers use `dim`.
 * `windows` lights a building's walls after dark: a pane per floor (3.4 m) and bay (3.2 m), about
 * two in five lit, warm with a few cool ones, averaging out to a glow from far away.
 */
import { color, cos, dot, float, floor, fract, length, mix, positionWorld, cameraPosition, sin, smoothstep, step, time, uniform, vec2 } from 'three/tsl';

export const night = uniform(0);

/** the sun's side on the ground plane (x, z), normalised: matches the sun at (-900, 1600, 700) */
const SUN_XZ = vec2(-0.79, 0.61);
/**
 * Warm mid-tone building colour with clear faces: walls a greige that darkens a little with height
 * (towers read against the low-rise), the sun side lighter than the shade side, pale roofs and a
 * darker foot. `y` is the height on the wall (m), `h` the building's height, `n` its normal (local).
 */
export function facade(y, h, n, seed) {
  const low = mix(color('#cfc7bb'), color('#d6cfc4'), seed.abs());
  const tower = mix(color('#b9b1a6'), color('#c2bab0'), seed.abs());
  const wall = mix(low, tower, smoothstep(25, 140, h));
  const roof = mix(color('#ebe5db'), color('#e2dbd0'), smoothstep(25, 140, h));
  const up = smoothstep(0.5, 0.9, n.y);
  const side = dot(n.xz, SUN_XZ).mul(0.5).add(0.5);
  const face = mix(float(0.8), float(1.05), side);
  // a darker foot: contact shade over the first floors
  const ao = mix(float(0.72), float(1), smoothstep(0, 9, y));
  return mix(wall.mul(face).mul(ao), roof, up);
}
/** 0 until dusk, 1 at full night */
export const dark = smoothstep(0.45, 1, night);
/** an unlit layer's colour after dark */
export const dim = (c) => mix(c, c.mul(0.22).add(color('#121823').mul(0.6)), dark);

/**
 * Emissive light from windows. `y` is the height on the wall (m), `n` the wall's normal (local),
 * `seed` a per-building number, `tall` 0..1 whether the building has floors worth lighting.
 */
export function windows(y, n, seed, tall) {
  const p = positionWorld.xz;
  const along = dot(p, vec2(n.z.negate(), n.x)).div(3.2);
  const fy = y.div(3.4);
  const cell = vec2(floor(along), floor(fy));
  const h = fract(sin(dot(cell, vec2(12.9898, 78.233)).add(seed.mul(43.13))).mul(43758.5453));
  // a slow life: each window has its own ~25 s beat, and on some beats it switches (never a strobe)
  const beat = floor(time.mul(0.04).add(h.mul(13.7)));
  const turn = fract(sin(beat.mul(91.3).add(h.mul(311.7))).mul(43758.5453));
  const lit = step(0.74, mix(h, turn, 0.16)).mul(float(0.9).add(sin(time.mul(0.5).add(h.mul(40))).mul(0.1)));
  const pane = step(0.16, fract(along)).mul(step(fract(along), 0.84)).mul(step(0.22, fract(fy))).mul(step(fract(fy), 0.82));
  // far away the panes are below a pixel: their average instead
  const dist = length(positionWorld.sub(cameraPosition));
  const detail = smoothstep(3200, 1200, dist);
  const glow = mix(float(0.05), lit.mul(pane), detail);
  const wall = float(1).sub(step(0.5, n.y.abs())).mul(step(2.6, y)).mul(tall);
  const tone = mix(color('#ffc27a'), color('#dfe9ff'), step(0.93, h));
  // dusk: a few windows already on
  const on = mix(smoothstep(0.3, 0.45, night).mul(0.35), float(1), dark);
  return tone.mul(glow.mul(wall).mul(on).mul(1.05));
}
