/** Where things stand on the map, in local metres. */
import type { Event, Graph } from '@rooms/core';
import { toLocal, distanceM, type LatLng } from './projection';

export const HORIZON = 1450;
/** true-to-scale radius round the user */
const NEAR = 600;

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
  if (d <= NEAR) return { x: l.x, z: l.z, far: null };
  // beyond the near zone distance is compressed (log), so a hackathon in Waterloo or California
  // still stands in frame at its true bearing; the label carries the real distance
  const r = NEAR + 110 * Math.log10(d / NEAR);
  return { x: (l.x / d) * r, z: (l.z / d) * r, far: d > HORIZON ? distanceM(origin, p) : null };
}

/** Event spots; several events at one venue fan round it so their pillars do not overlap. */
export function eventSpots(origin: LatLng, g: Graph): Map<string, Spot> {
  const out = new Map<string, Spot>();
  const byVenue = new Map<string, Event[]>();
  const homeless: Event[] = [];
  const where = new Map<string, LatLng>();
  for (const e of Object.values(g.events)) {
    const pl = e.placeId ? g.places[e.placeId] : null;
    const ll = e.lat != null && e.lng != null ? { lat: e.lat, lng: e.lng } : pl ? { lat: pl.lat, lng: pl.lng } : null;
    if (!ll) { homeless.push(e); continue; }
    where.set(e.id, ll);
    const key = `${ll.lat.toFixed(4)},${ll.lng.toFixed(4)}`;
    (byVenue.get(key) ?? byVenue.set(key, []).get(key)!).push(e);
  }
  // events with no known venue (online, or not yet resolved) stand on a ring round the user
  homeless.sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? '') || a.id.localeCompare(b.id));
  homeless.forEach((e, i) => {
    const a = -Math.PI / 2 + 0.9 + (i / Math.max(homeless.length, 5)) * Math.PI * 2;
    const r = 560 + (i % 2) * 90;
    out.set(e.id, { x: Math.cos(a) * r, z: Math.sin(a) * r, far: null });
  });
  for (const list of byVenue.values()) {
    list.sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? ''));
    const base = placeLatLng(origin, where.get(list[0].id)!);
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
