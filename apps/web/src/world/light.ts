// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/**
 * Time of day shared by every material: `night` is 0 by day, 0.45 at dusk, 1 at night
 * (`?tod=dusk|night`). Lit materials darken through the lights; unlit ground layers use `dim`.
 * `windows` lights a building's walls after dark: a pane per floor (3.4 m) and bay (3.2 m), about
 * two in five lit, warm with a few cool ones, averaging out to a glow from far away.
 */
import { color, cos, dot, float, floor, fract, length, mix, positionWorld, cameraPosition, sin, smoothstep, step, uniform, vec2 } from 'three/tsl';

export const night = uniform(0);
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
  const lit = step(0.74, h);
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
