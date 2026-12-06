/**
 * Where a person has been, from the graph's own edges (attended, hosted, works at, role at and the
 * like, to an event or a place that has a position), and the order a growing graph reaches the map
 * (closest to you first, then outward). Pure: no I/O, no store.
 */
import type { Edge, Graph, NodeRef } from '@rooms/core';

export interface LatLng { lat: number; lng: number }

export interface Appearance {
  ref: NodeRef;
  name: string;
  /** the event's start (ISO), null for a place or an undated event */
  date: string | null;
  /** the edge kind that puts them there */
  kind: string;
  /** epoch ms, 0 when undated */
  t: number;
  at: LatLng;
}

/** edges from a person to a place that mean they have been there */
const PLACE_TIES = new Set(['works_at', 'role_at', 'attended', 'hosted']);

const eventAt = (g: Graph, id: string): LatLng | null => {
  const e = g.events[id];
  if (!e) return null;
  if (e.lat != null && e.lng != null) return { lat: e.lat, lng: e.lng };
  const pl = e.placeId ? g.places[e.placeId] : null;
  return pl ? { lat: pl.lat, lng: pl.lng } : null;
};

/** a person's edges to events and places, for everyone at once (one pass over the edges) */
export type EdgeIndex = Map<string, Edge[]>;
export function indexOutEdges(g: Graph): EdgeIndex {
  const m: EdgeIndex = new Map();
  for (const e of g.edges) {
    if (e.src.kind !== 'person' || (e.dst.kind !== 'event' && e.dst.kind !== 'place')) continue;
    (m.get(e.src.id) ?? m.set(e.src.id, []).get(e.src.id)!).push(e);
  }
  return m;
}

/**
 * Every real place this person is linked to, most recent first (undated last). An event with no known
 * position is left out: nothing is placed that the data does not place. A place that is already the
 * venue of one of their events is not listed twice.
 */
export function appearancesOf(g: Graph, personId: string, idx: EdgeIndex = indexOutEdges(g)): Appearance[] {
  const out: Appearance[] = [];
  const seen = new Set<string>();
  const venues = new Set<string>();
  const mine = idx.get(personId) ?? [];
  for (const e of mine) {
    if (e.dst.kind !== 'event') continue;
    const ev = g.events[e.dst.id];
    const at = eventAt(g, e.dst.id);
    if (!ev || !at || seen.has('event:' + ev.id)) continue;
    seen.add('event:' + ev.id);
    if (ev.placeId) venues.add(ev.placeId);
    const t = ev.startsAt ? Date.parse(ev.startsAt) : NaN;
    out.push({ ref: { kind: 'event', id: ev.id }, name: ev.name, date: ev.startsAt ?? null, kind: e.kind, t: Number.isFinite(t) ? t : 0, at });
  }
  for (const e of mine) {
    if (e.dst.kind !== 'place' || !PLACE_TIES.has(e.kind)) continue;
    const pl = g.places[e.dst.id];
    if (!pl || venues.has(pl.id) || seen.has('place:' + pl.id)) continue;
    seen.add('place:' + pl.id);
    out.push({ ref: { kind: 'place', id: pl.id }, name: pl.name, date: null, kind: e.kind, t: 0, at: { lat: pl.lat, lng: pl.lng } });
  }
  return out.sort((a, b) => b.t - a.t || a.name.localeCompare(b.name));
}

/** metres between two points (flat-earth is plenty inside a city) */
export function metres(a: LatLng, b: LatLng): number {
  const k = Math.PI / 180, dy = (b.lat - a.lat) * 111320, dx = (b.lng - a.lng) * 111320 * Math.cos(((a.lat + b.lat) / 2) * k);
  return Math.hypot(dx, dy);
}

/**
 * The order new nodes reach the map: rooms and places first (people need somewhere to stand), then
 * people by how near their nearest known place is to `origin`; people with no place come last. Ties
 * keep the id order, so the same graph always reveals the same way.
 */
export function revealOrder(g: Graph, origin: LatLng | null, ids: string[]): string[] {
  const near = new Map<string, number>();
  if (origin) {
    for (const id of ids) {
      const p = g.places[id], e = g.events[id];
      if (p) near.set(id, metres(origin, p));
      else if (e) { const at = eventAt(g, id); if (at) near.set(id, metres(origin, at)); }
    }
    const idx = indexOutEdges(g);
    for (const id of ids) {
      if (!g.people[id]) continue;
      let best = Infinity;
      for (const a of appearancesOf(g, id, idx)) best = Math.min(best, metres(origin, a.at));
      near.set(id, best);
    }
  }
  const tier = (id: string) => (g.people[id] ? 1 : 0);
  return [...ids].sort((a, b) => tier(a) - tier(b) || (near.get(a) ?? Infinity) - (near.get(b) ?? Infinity) || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * A slice of a graph for replaying a run in the browser (dev only): the nearest `n` people with their
 * edges, and the events and places those edges reach.
 */
export function sliceGraph(g: Graph, origin: LatLng | null, n: number): Graph {
  const ids = revealOrder(g, origin, Object.keys(g.people).filter((id) => id !== g.meId)).slice(0, n);
  const keep = new Set([g.meId, ...ids]);
  const edges = g.edges.filter((e) => (e.src.kind !== 'person' || keep.has(e.src.id)) && (e.dst.kind !== 'person' || keep.has(e.dst.id)));
  const ev = new Set<string>(), pl = new Set<string>();
  for (const e of edges) for (const r of [e.src, e.dst]) { if (r.kind === 'event') ev.add(r.id); else if (r.kind === 'place') pl.add(r.id); }
  for (const id of ev) { const p = g.events[id]?.placeId; if (p) pl.add(p); }
  const pick = <T,>(m: Record<string, T>, s: Set<string>) => Object.fromEntries(Object.entries(m).filter(([k]) => s.has(k)));
  return { ...g, people: pick(g.people, keep), events: pick(g.events, ev), places: pick(g.places, pl), edges };
}
