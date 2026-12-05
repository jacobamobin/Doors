/**
 * Each person's dot colour: the dominant colour of their portrait, brought into one palette. The
 * portrait (already same-origin through the /portrait proxy) is drawn to a tiny canvas and its pixels
 * averaged, weighted by saturation, skipping near-white, near-black and transparent ones. The result
 * goes to OKLCH, lightness and chroma are clamped into a fixed band (nothing muddy, nothing neon) and
 * the hue is kept. No portrait, a grey one or a failure: a stable hue from a hash of the person's id.
 * Cached per id in memory and localStorage.
 */
import * as THREE from 'three/webgpu';

const L_MIN = 0.62, L_MAX = 0.75, C_MIN = 0.11, C_MAX = 0.17;
const KEY = 'doors.dotColour.v2';

type RGB = [number, number, number]; // sRGB 0..1

const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function rgbToOklch([r, g, b]: RGB): [number, number, number] {
  const R = toLin(r), G = toLin(g), B = toLin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const Bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, Bb), (Math.atan2(Bb, A) * 180) / Math.PI];
}

function oklchToRgb(L: number, C: number, h: number): RGB {
  const hr = (h * Math.PI) / 180, A = C * Math.cos(hr), B = C * Math.sin(hr);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const R = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const G = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const Bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return [R, G, Bl].map((c) => Math.min(1, Math.max(0, toSrgb(c)))) as RGB;
}

/** into the band: lightness and chroma clamped, hue kept */
function normalise(rgb: RGB): RGB {
  const [L, C, h] = rgbToOklch(rgb);
  return oklchToRgb(Math.min(L_MAX, Math.max(L_MIN, L)), Math.min(C_MAX, Math.max(C_MIN, C)), h);
}

function hashHue(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 360;
}
const fromHash = (id: string): RGB => oklchToRgb((L_MIN + L_MAX) / 2, (C_MIN + C_MAX) / 2 + 0.01, hashHue(id));

const hex = (c: RGB) => '#' + c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
const unhex = (s: string): RGB => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255) as RGB;

const mem = new Map<string, RGB>();
let stored: Record<string, string> = {};
try { stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { stored = {}; }
let saveTimer: ReturnType<typeof setTimeout> | null = null;
function persist(id: string, c: RGB) {
  stored[id] = hex(c);
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; try { localStorage.setItem(KEY, JSON.stringify(stored)); } catch { /* full or blocked */ } }, 1500);
}

const scratch = typeof document !== 'undefined' ? document.createElement('canvas') : null;
if (scratch) { scratch.width = 12; scratch.height = 12; }

/** The portrait's dominant colour, or null when it has none worth keeping (grey, blank, tainted). */
function sample(img: CanvasImageSource): RGB | null {
  const ctx = scratch?.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.clearRect(0, 0, 12, 12);
    ctx.drawImage(img, 0, 0, 12, 12);
    const d = ctx.getImageData(0, 0, 12, 12).data;
    let r = 0, g = 0, b = 0, w = 0;
    for (let i = 0; i < d.length; i += 4) {
      const R = d[i], G = d[i + 1], B = d[i + 2], A = d[i + 3];
      if (A < 128) continue;
      const hi = Math.max(R, G, B), lo = Math.min(R, G, B);
      if (lo > 232 || hi < 24) continue;
      const k = (hi - lo) / 255 + 0.04;
      r += R * k; g += G * k; b += B * k; w += k;
    }
    if (w < 0.5) return null;
    const c: RGB = [r / w / 255, g / w / 255, b / w / 255];
    return rgbToOklch(c)[1] < 0.025 ? null : c;
  } catch { return null; } // a tainted canvas
}

/** The dot colour for a person now: cached, else the hash colour until the portrait is read. */
export function dotColour(id: string): RGB {
  const have = mem.get(id);
  if (have) return have;
  const s = stored[id];
  const c = s ? unhex(s) : fromHash(id);
  mem.set(id, c);
  return c;
}

/** Read a loaded portrait for `id` (once per id; later calls are free). */
export function learnColour(id: string, img: CanvasImageSource) {
  if (stored[id]) return;
  const raw = sample(img);
  const c = raw ? normalise(raw) : fromHash(id);
  mem.set(id, c);
  persist(id, c);
}

/** linear-space THREE colour of a person's dot */
export function dotColor3(id: string, out = new THREE.Color()): THREE.Color {
  const [r, g, b] = dotColour(id);
  return out.setRGB(r, g, b, THREE.SRGBColorSpace);
}
