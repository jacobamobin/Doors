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

/**
 * The city view (the Toronto layer): the whole city opens out instead of folding onto a ring round
 * you. Beyond the near zone distance grows as a gentle power of the true distance, so downtown keeps
 * its shape and Mississauga, Markham and Scarborough stand where they are, a little drawn in. Past
 * CITY_REACH a venue is outside the visible city (an edge chip, for city events).
 */
export const CITY_REACH = 26000;
const CITY_POW = 0.42;
let cityView = false;
export function setCityView(on: boolean) { cityView = on; }
export function isCityView() { return cityView; }
const cityR = (d: number) => NEAR * Math.pow(d / NEAR, CITY_POW);

/** Events beyond the horizon sit on a ring at their true bearing, labelled with the real distance. */
export function placeLatLng(origin: LatLng, p: LatLng): Spot {
  const l = toLocal(origin, p);
  const d = Math.hypot(l.x, l.z);
  if (d <= NEAR) return { x: l.x, z: l.z, far: null };
  // beyond the near zone distance is compressed (log), so a hackathon in Waterloo or California
  // still stands in frame at its true bearing; the label carries the real distance
  const r = cityView
    ? d <= CITY_REACH ? cityR(d) : cityR(CITY_REACH) + 110 * Math.log10(d / CITY_REACH)
    : NEAR + 110 * Math.log10(d / NEAR);
  return { x: (l.x / d) * r, z: (l.z / d) * r, far: d > HORIZON ? distanceM(origin, p) : null };
}
/** How far the city view's map reaches, in world units. */
export const cityRadius = () => cityR(CITY_REACH);

/** Event spots; several events at one venue fan round it so their pillars do not overlap. Events
 * with no known venue are returned in `homeless`, for the caller to seat on its own stable arc. */
export function eventSpots(origin: LatLng, g: Graph, wet: (x: number, z: number) => boolean = () => false): { spots: Map<string, Spot>; homeless: string[] } {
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
  homeless.sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? '') || a.id.localeCompare(b.id));
  for (const list of byVenue.values()) {
    list.sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? '') || a.id.localeCompare(b.id));
    const base = dry(placeLatLng(origin, where.get(list[0].id)!), wet);
    list.forEach((e, i) => {
      if (list.length === 1) return out.set(e.id, base);
      const a = (i / list.length) * Math.PI * 2 + 0.6;
      const r = 34 + list.length * 4;
      out.set(e.id, { x: base.x + Math.cos(a) * r, z: base.z + Math.sin(a) * r, far: base.far });
    });
  }
  return { spots: out, homeless: homeless.map((e) => e.id) };
}

/** A spot that the log compression (or a lakeside venue) put in the water walks inland along its bearing. */
export function dry(s: Spot, wet: (x: number, z: number) => boolean): Spot {
  if (!wet(s.x, s.z)) return s;
  const d = Math.hypot(s.x, s.z) || 1;
  for (let r = d - 40; r > 120; r -= 40) if (!wet((s.x / d) * r, (s.z / d) * r)) return { ...s, x: (s.x / d) * r, z: (s.z / d) * r };
  return s;
}

/**
 * Slot k on the arc for events with no venue: a tidy fan up-screen of the user (the far side from
 * the ask bar), seven to a row, rows further out. Slots in the water are skipped by the caller.
 */
export function arcSlot(k: number, up: number): { x: number; z: number } {
  const row = Math.floor(k / 7), j = k % 7;
  const off = (j % 2 ? 1 : -1) * Math.ceil(j / 2); // 0, 1, -1, 2, -2, 3, -3
  const r = 470 + row * 190;
  const a = up + off * (190 / r);
  return { x: Math.cos(a) * r, z: Math.sin(a) * r };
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
