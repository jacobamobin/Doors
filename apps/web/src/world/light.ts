// @ts-nocheck -- TSL node typings fight swizzles and overloads; the shader graph is checked at runtime by three.
/**
 * The building look shared by every city material: an architectural model in soft daylight. Crisp,
 * slightly cool near-white roofs; walls a clear step darker, shaded by which way they face (the sun
 * side warm and light, the shade side cooler and darker); a soft contact shadow at the foot; on
 * towers, close in, glass bands per floor that pick up a little sky. No emissive light: the accent
 * and the people stay the most saturated, brightest things on screen.
 */
import { abs, cameraPosition, color, dot, float, fract, length, mix, normalize, normalWorld, positionWorld, pow, smoothstep, step, uniform, vec2 } from 'three/tsl';

/** 0 in 3D, 1 straight down (2D): buildings settle to footprints with a slight shade */
export const flat = uniform(0);
/** how much of a building's height stands in the 2D/3D blend */
export const flatH = () => mix(float(1), float(0.025), flat);

/** the sun's side on the ground plane (x, z), normalised: matches the sun at (-900, 1600, 700) */
const SUN_XZ = vec2(-0.79, 0.61);

/**
 * A building's colour. `y` is the height on the wall (m), `h` the building's height, `n` its normal
 * (local), `seed` a per-building number in -1..1.
 */
export function facade(y, h, n, seed) {
  const low = mix(color('#d9d3ca'), color('#e0dad1'), seed.abs());
  const tower = mix(color('#cbc8c4'), color('#d3d1cd'), seed.abs());
  const wall = mix(low, tower, smoothstep(25, 140, h));
  // in 2D the roofs read as footprints: a soft grey step below the white ground
  const roof = mix(mix(color('#fbfcfd'), color('#f4f6f8'), seed.abs()), mix(color('#e4e2df'), color('#dcdad6'), seed.abs()), flat);
  const up = smoothstep(0.5, 0.9, n.y);
  // directional shading: the sun side warm and full, the shade side a cooler, darker step
  const side = dot(n.xz, SUN_XZ).mul(0.5).add(0.5);
  const shade = mix(wall.mul(color('#e4e8f0')).mul(0.84), wall.mul(1.04), smoothstep(0.15, 0.85, side));
  // contact shadow over the first floors, and a lift toward the top of tall things
  const ao = mix(float(0.66), float(1), smoothstep(0, 10, y).pow(0.8));
  const lift = mix(float(0.98), float(1.05), smoothstep(20, 220, y));
  return mix(shade.mul(ao).mul(lift), roof, up);
}

/**
 * Glass on towers, close in: a band per floor (3.4 m) a touch darker and cooler, catching a little
 * more sky the more obliquely it is seen. A multiplier on the facade colour; 1 where there is none.
 */
export function glass(y, n, h) {
  const dist = length(positionWorld.sub(cameraPosition));
  const near = smoothstep(4500, 1600, dist);
  const wallSide = float(1).sub(step(0.5, n.y.abs()));
  const band = step(0.4, fract(y.div(3.4))).mul(step(24, h)).mul(step(4, y)).mul(wallSide);
  const v = normalize(cameraPosition.sub(positionWorld));
  const fres = pow(float(1).sub(abs(dot(normalWorld, v))), 2);
  const tint = mix(color('#c9d4e2'), color('#e9eef5'), fres);
  return mix(color('#ffffff'), tint, band.mul(near).mul(0.55));
}
