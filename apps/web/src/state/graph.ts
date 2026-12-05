/** Client-side graph helpers for rendering (layout, connections, paths). Pure; no I/O. */
import { plain } from '@/ui/format';
import type { Edge, Graph, NodeRef } from '@rooms/core';

const MIN_CONFIDENCE = 0.6;
export const refKey = (n: NodeRef) => `${n.kind}:${n.id}`;
export const sameRef = (a: NodeRef | null | undefined, b: NodeRef | null | undefined) => !!a && !!b && a.kind === b.kind && a.id === b.id;

export function visible(g: Graph): Graph {
  // headlines and roles reach the screen only as plain text (never a raw array or a row of emoji)
  const people = Object.fromEntries(
    Object.entries(g.people)
      .filter(([id, p]) => id === g.meId || (!p.hidden && p.confidence >= MIN_CONFIDENCE))
      .map(([id, p]) => [id, { ...p, headline: plain(p.headline), publicRole: plain(p.publicRole) }]),
  );
  const has = (r: NodeRef) => (r.kind === 'person' ? !!people[r.id] : r.kind === 'event' ? !!g.events[r.id] : !!g.places[r.id]);
  return { ...g, people, edges: g.edges.filter((e) => has(e.src) && has(e.dst)) };
}

export function nodeName(g: Graph, n: NodeRef): string {
  if (n.kind === 'person') return g.people[n.id]?.name ?? 'Someone';
  if (n.kind === 'event') return g.events[n.id]?.name ?? 'An event';
  return g.places[n.id]?.name ?? 'A place';
}

export const eventTime = (g: Graph, id: string) => {
  const s = g.events[id]?.startsAt;
  return s ? Date.parse(s) : NaN;
};

/** Edges touching a node; a place also gets synthetic "held here" links to its events. */
export function connectionsOf(g: Graph, n: NodeRef): Edge[] {
  const out = g.edges.filter((e) => (e.src.kind === n.kind && e.src.id === n.id) || (e.dst.kind === n.kind && e.dst.id === n.id));
  if (n.kind === 'place')
    for (const e of Object.values(g.events))
      if (e.placeId === n.id)
        out.push({ id: 'held:' + e.id, src: { kind: 'event', id: e.id }, dst: n, kind: 'hosted', evidence: `${e.name} was held here`, sourceUrl: e.url, confidence: 1, confirmed: false });
  if (n.kind === 'event') {
    const ev = g.events[n.id];
    if (ev?.placeId && g.places[ev.placeId])
      out.push({ id: 'held:' + ev.id, src: n, dst: { kind: 'place', id: ev.placeId }, kind: 'hosted', evidence: `Held at ${g.places[ev.placeId].name}`, sourceUrl: ev.url, confidence: 1, confirmed: false });
  }
  return out;
}

export const otherEnd = (e: Edge, n: NodeRef): NodeRef => (e.src.kind === n.kind && e.src.id === n.id ? e.dst : e.src);

export interface Index {
  attended: Map<string, Set<string>>; // person → events
  attendees: Map<string, Set<string>>; // event → people
  mates: Map<string, Map<string, Edge>>; // person → person → teammate edge
}

export function indexGraph(g: Graph): Index {
  const attended = new Map<string, Set<string>>();
  const attendees = new Map<string, Set<string>>();
  const mates = new Map<string, Map<string, Edge>>();
  const add = <K, V>(m: Map<K, Set<V>>, k: K, v: V) => (m.get(k) ?? m.set(k, new Set()).get(k)!).add(v);
  for (const e of g.edges) {
    if ((e.kind === 'attended' || e.kind === 'hosted') && e.src.kind === 'person' && e.dst.kind === 'event') {
      add(attended, e.src.id, e.dst.id);
      add(attendees, e.dst.id, e.src.id);
    } else if (e.kind === 'teammate' && e.src.kind === 'person' && e.dst.kind === 'person') {
      (mates.get(e.src.id) ?? mates.set(e.src.id, new Map()).get(e.src.id)!).set(e.dst.id, e);
      (mates.get(e.dst.id) ?? mates.set(e.dst.id, new Map()).get(e.dst.id)!).set(e.src.id, e);
    }
  }
  return { attended, attendees, mates };
}

/** People who share a team or an event with me. */
export function knows(g: Graph, ix: Index): Set<string> {
  const out = new Set<string>();
  for (const id of ix.mates.get(g.meId)?.keys() ?? []) out.add(id);
  for (const ev of ix.attended.get(g.meId) ?? []) for (const p of ix.attendees.get(ev) ?? []) out.add(p);
  out.delete(g.meId);
  return out;
}

/**
 * Where a person stands: the most recent event they share with me (up to `until`), else the most
 * recent event they attended, else null (they ring round me).
 */
export function homeEvent(g: Graph, ix: Index, personId: string, until = Infinity): string | null {
  const mine = ix.attended.get(g.meId) ?? new Set();
  let best: string | null = null, bestT = -Infinity, shared = false;
  for (const ev of ix.attended.get(personId) ?? []) {
    const e = g.events[ev];
    if (!e) continue;
    const t = eventTime(g, ev);
    const tt = Number.isFinite(t) ? t : 0;
    if (tt > until) continue;
    const s = mine.has(ev);
    if ((s && !shared) || (s === shared && tt > bestT)) {
      best = ev; bestT = tt; shared = s;
    }
  }
  return best;
}

export interface PathStep {
  personId: string;
  evidence: string;
  sourceUrl: string;
}

/** Shortest chain of people from `from` to `to` over teammate and shared-event links. */
export function pathBetween(g: Graph, ix: Index, from: string, to: string, maxHops = 3): PathStep[] | null {
  if (from === to) return [];
  const prev = new Map<string, { from: string; evidence: string; sourceUrl: string }>();
  let frontier = [from];
  const seen = new Set([from]);
  for (let hop = 0; hop < maxHops && frontier.length; hop++) {
    const next: string[] = [];
    for (const a of frontier) {
      const nbrs: [string, string, string][] = [];
      for (const [b, e] of ix.mates.get(a) ?? []) nbrs.push([b, e.evidence, e.sourceUrl]);
      for (const ev of ix.attended.get(a) ?? []) {
        const E = g.events[ev];
        for (const b of ix.attendees.get(ev) ?? []) nbrs.push([b, `Both at ${E?.name ?? 'an event'}`, E?.url ?? '']);
      }
      for (const [b, evidence, sourceUrl] of nbrs) {
        if (seen.has(b)) continue;
        seen.add(b);
        prev.set(b, { from: a, evidence, sourceUrl });
        if (b === to) {
          const steps: PathStep[] = [];
          let cur = to;
          while (cur !== from) {
            const p = prev.get(cur)!;
            steps.unshift({ personId: cur, evidence: p.evidence, sourceUrl: p.sourceUrl });
            cur = p.from;
          }
          return steps;
        }
        next.push(b);
      }
    }
    frontier = next;
  }
  return null;
}

/** Events both people attended, newest first. */
export function sharedEvents(g: Graph, ix: Index, a: string, b: string): string[] {
  const A = ix.attended.get(a) ?? new Set(), B = ix.attended.get(b) ?? new Set();
  return [...A].filter((e) => B.has(e)).sort((x, y) => (eventTime(g, y) || 0) - (eventTime(g, x) || 0));
}
