/** Loads the map area round the user (static pre-warmed file near Stan HQ, else the buildings route). */
import type { CompactArea } from './osm';
import { STAN_HQ, toLocal, type LatLng } from './projection';

export interface Area {
  buildings: { ring: Float32Array; h: number; base: number }[];
  water: Float32Array[];
  shore: Float32Array[];
  parks: Float32Array[];
  seeds: [number, number][];
}

export async function loadArea(origin: LatLng): Promise<Area> {
  const s = toLocal(STAN_HQ, origin);
  const near = Math.hypot(s.x, s.z) < 600;
  const res = await fetch(near ? '/buildings/stan-hq.json' : `/api/buildings?lat=${origin.lat}&lng=${origin.lng}&with=ground`);
  if (!res.ok) throw new Error('buildings ' + res.status);
  const a = (await res.json()) as CompactArea;
  const o = toLocal(origin, a.origin);
  const conv = (r: number[], from = 0) => {
    const out = new Float32Array(r.length - from);
    for (let i = from; i < r.length; i += 2) {
      out[i - from] = r[i] / 10 + o.x;
      out[i - from + 1] = r[i + 1] / 10 + o.z;
    }
    return out;
  };
  return {
    buildings: a.b.map((b) => ({ ring: conv(b, 2), h: b[0] / 10, base: b[1] / 10 })),
    water: a.water.map((r) => conv(r)),
    shore: a.shore.map((r) => conv(r)),
    parks: a.parks.map((r) => conv(r)),
    seeds: (a.seeds ?? []).map(([x, z]) => [x + o.x, z + o.z]),
  };
}

/**
 * Rasterise water and parks into a ground mask: R = water, G = park. Lake shore lines are drawn as
 * walls and flood-filled from the seeds, which handles islands without assembling polygons.
 */
export function groundMask(area: Area, extent: number, size = 2048): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const k = size / (2 * extent);
  const px = (x: number) => (x + extent) * k;
  const trace = (r: Float32Array, close: boolean) => {
    ctx.beginPath();
    for (let i = 0; i < r.length; i += 2) (i ? ctx.lineTo : ctx.moveTo).call(ctx, px(r[i]), px(r[i + 1]));
    if (close) ctx.closePath();
  };
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  // shore walls in blue, flood-filled below
  ctx.strokeStyle = 'rgb(0,0,255)';
  ctx.lineWidth = 2.5;
  for (const r of area.shore) { trace(r, false); ctx.stroke(); }
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  if (area.seeds.length && area.shore.length) {
    const stack: number[] = [];
    for (const [x, z] of area.seeds) {
      const i = Math.floor(px(z)) * size + Math.floor(px(x));
      if (i >= 0 && i < size * size) stack.push(i);
    }
    while (stack.length) {
      const i = stack.pop()!;
      const o = i * 4;
      if (d[o] === 255 || d[o + 2] > 0) continue;
      d[o] = 255;
      const x = i % size;
      if (x > 0) stack.push(i - 1);
      if (x < size - 1) stack.push(i + 1);
      if (i >= size) stack.push(i - size);
      if (i < size * size - size) stack.push(i + size);
    }
    // shore pixels count as water so the edge has no seam
    for (let o = 0; o < d.length; o += 4) if (d[o + 2] > 0) { d[o] = 255; d[o + 2] = 0; }
  }
  ctx.putImageData(img, 0, 0);
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = 'rgb(0,255,0)';
  for (const r of area.parks) { trace(r, true); ctx.fill(); }
  ctx.fillStyle = 'rgb(255,0,0)';
  for (const r of area.water) { trace(r, true); ctx.fill(); }
  return c;
}
