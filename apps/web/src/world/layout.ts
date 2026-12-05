/** Where things stand on the map, in local metres. */
import type { Event, Graph } from '@rooms/core';
import { toLocal, distanceM, type LatLng } from './projection';

export const HORIZON = 1450;

export interface Spot {
  x: number;
  z: number;
  /** metres from the user when the true location is beyond the horizon ring */
  far: number | null;
}

/** Events beyond the horizon sit on a ring at their true bearing, labelled with the real distance. */
export function placeLatLng(origin: LatLng, p: LatLng): Spot {
  const l = toLocal(origin, p);
  const d = Math.hypot(l.x, l.z);
  if (d <= HORIZON) return { x: l.x, z: l.z, far: null };
  const r = HORIZON + 120 * Math.log10(d / HORIZON);
  return { x: (l.x / d) * r, z: (l.z / d) * r, far: distanceM(origin, p) };
}

/** Event spots; several events at one venue fan round it so their pillars do not overlap. */
export function eventSpots(origin: LatLng, g: Graph): Map<string, Spot> {
  const out = new Map<string, Spot>();
  const byVenue = new Map<string, Event[]>();
  for (const e of Object.values(g.events)) {
    if (e.lat == null || e.lng == null) continue;
    const key = `${e.lat.toFixed(4)},${e.lng.toFixed(4)}`;
    (byVenue.get(key) ?? byVenue.set(key, []).get(key)!).push(e);
  }
  for (const list of byVenue.values()) {
    list.sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? ''));
    const base = placeLatLng(origin, { lat: list[0].lat!, lng: list[0].lng! });
    list.forEach((e, i) => {
      if (list.length === 1) return out.set(e.id, base);
      const a = (i / list.length) * Math.PI * 2 + 0.6;
      const r = 34 + list.length * 4;
      out.set(e.id, { x: base.x + Math.cos(a) * r, z: base.z + Math.sin(a) * r, far: base.far });
    });
  }
  return out;
}

/** k-th slot in hexagonal rings round a centre (ring 1 holds 6, ring 2 holds 12, …). */
export function ringSlot(k: number, spacing: number, phase = 0): [number, number] {
  let ring = 1, start = 0;
  while (k >= start + 6 * ring) {
    start += 6 * ring;
    ring++;
  }
  const j = k - start, n = 6 * ring;
  const a = phase + (j / n) * Math.PI * 2 + (ring % 2 ? 0 : Math.PI / n);
  return [Math.cos(a) * ring * spacing, Math.sin(a) * ring * spacing];
}
