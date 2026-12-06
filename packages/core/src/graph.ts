import { MIN_CONFIDENCE, type Edge, type Event, type Graph, type NodeRef } from './types';
import { isPostPresence } from './social';
import { passEvidence, passIsTie } from './passrule';

/** Drops hidden and low-confidence people (the owner of the graph is kept unless hidden) and every edge that touches them. */
export function visible(g: Graph): Graph {
  const people: Graph['people'] = {};
  for (const [id, p] of Object.entries(g.people)) {
    if (p.hidden) continue;
    if (p.confidence < MIN_CONFIDENCE && id !== g.meId) continue;
    people[id] = p;
  }
  const ok = (r: NodeRef) => r.kind !== 'person' || r.id in people;
  return { ...g, people, edges: g.edges.filter((e) => ok(e.src) && ok(e.dst)) };
}

interface Ev { text: string; sourceUrl: string; w: number }
const weight = (e: Edge) => (e.confirmed ? 2 : 1);
const ATTEND = new Set(['attended', 'hosted']);

/** Adjacency over the visible graph: teammate edge, shared attended/hosted event, or shared works_at place. */
class Index {
  teammates = new Map<string, Edge[]>();
  /** event id -> person id -> edge */
  atEvent = new Map<string, Map<string, Edge>>();
  /** place id -> person id -> edge (works_at) */
  atPlace = new Map<string, Map<string, Edge>>();
  /** person id -> event ids / place ids */
  eventsOf = new Map<string, Set<string>>();
  placesOf = new Map<string, Set<string>>();
  /** StreetPass ties (talked or longer) between the owner and someone: person id -> evidence. */
  met = new Map<string, { other: string; ev: Ev }[]>();
  /** Public-data ties between two people (TIE_KINDS: shared GitHub repo, mutual follow, small org, coworkers, same program): person id -> evidence. */
  tied = new Map<string, { other: string; ev: Ev }[]>();

  constructor(readonly g: Graph) {
    const add = <T>(m: Map<string, T[]>, k: string, v: T) => m.set(k, [...(m.get(k) ?? []), v]);
    const nest = (m: Map<string, Map<string, Edge>>, a: string, b: string, e: Edge) => {
      if (!m.has(a)) m.set(a, new Map());
      // A stronger tie replaces presence that only comes from a public post.
      const prev = m.get(a)!.get(b);
      if (!prev || (isPostPresence(prev) && !isPostPresence(e))) m.get(a)!.set(b, e);
    };
    const set = (m: Map<string, Set<string>>, k: string, v: string) => m.set(k, (m.get(k) ?? new Set()).add(v));
    for (const e of g.edges) {
      if (e.kind === 'teammate' && e.src.kind === 'person' && e.dst.kind === 'person') {
        add(this.teammates, e.src.id, e);
        add(this.teammates, e.dst.id, e);
      } else if (ATTEND.has(e.kind) && e.src.kind === 'person' && e.dst.kind === 'event') {
        nest(this.atEvent, e.dst.id, e.src.id, e);
        set(this.eventsOf, e.src.id, e.dst.id);
      } else if (TIE_KINDS.has(e.kind) && e.src.kind === 'person' && e.dst.kind === 'person' && e.src.id !== e.dst.id) {
        const ev: Ev = { text: e.evidence, sourceUrl: e.sourceUrl, w: weight(e) };
        add(this.tied, e.src.id, { other: e.dst.id, ev });
        add(this.tied, e.dst.id, { other: e.src.id, ev });
      } else if (e.kind === 'works_at' && e.src.kind === 'person' && e.dst.kind === 'place') {
        nest(this.atPlace, e.dst.id, e.src.id, e);
        set(this.placesOf, e.src.id, e.dst.id);
      }
    }
    for (const p of g.streetpass ?? []) {
      if (!passIsTie(p) || p.personId === g.meId) continue;
      const ev: Ev = { text: passEvidence(p), sourceUrl: '', w: 1 };
      add(this.met, g.meId, { other: p.personId, ev });
      add(this.met, p.personId, { other: g.meId, ev });
    }
  }

  neighbours(id: string): Set<string> {
    const out = new Set<string>();
    for (const e of this.teammates.get(id) ?? []) out.add(e.src.id === id ? e.dst.id : e.src.id);
    for (const ev of this.eventsOf.get(id) ?? []) for (const o of this.atEvent.get(ev)!.keys()) out.add(o);
    for (const pl of this.placesOf.get(id) ?? []) for (const o of this.atPlace.get(pl)!.keys()) out.add(o);
    for (const m of this.met.get(id) ?? []) out.add(m.other);
    for (const m of this.tied.get(id) ?? []) out.add(m.other);
    out.delete(id);
    for (const o of [...out]) if (!(o in this.g.people)) out.delete(o);
    return out;
  }

  /** People tied to `id` directly (built together, met, a public person-to-person tie): never mere co-attendance. */
  direct(id: string): Set<string> {
    const out = new Set<string>();
    for (const e of this.teammates.get(id) ?? []) out.add(e.src.id === id ? e.dst.id : e.src.id);
    for (const m of this.met.get(id) ?? []) out.add(m.other);
    for (const m of this.tied.get(id) ?? []) out.add(m.other);
    out.delete(id);
    for (const o of [...out]) if (!(o in this.g.people)) out.delete(o);
    return out;
  }

  adjacent(a: string, b: string): boolean {
    return this.evidence(a, b).length > 0;
  }

  /** Every piece of evidence that links two adjacent people. */
  evidence(a: string, b: string): Ev[] {
    const out: Ev[] = [];
    for (const e of this.teammates.get(a) ?? [])
      if ((e.src.id === b || e.dst.id === b) && e.src.id !== e.dst.id) out.push({ text: e.evidence, sourceUrl: e.sourceUrl, w: weight(e) });
    for (const ev of this.eventsOf.get(a) ?? []) {
      const theirs = this.atEvent.get(ev)?.get(b);
      if (!theirs) continue;
      const name = this.g.events[ev]?.name ?? 'an event';
      out.push({ text: `Both at ${name}`, sourceUrl: theirs.sourceUrl, w: Math.max(weight(theirs), weight(this.atEvent.get(ev)!.get(a)!)) });
    }
    for (const pl of this.placesOf.get(a) ?? []) {
      const theirs = this.atPlace.get(pl)?.get(b);
      if (!theirs) continue;
      const name = this.g.places[pl]?.name ?? 'a place';
      out.push({ text: `Both work at ${name}`, sourceUrl: theirs.sourceUrl, w: weight(theirs) });
    }
    for (const m of this.met.get(a) ?? []) if (m.other === b) out.push({ ...m.ev });
    for (const m of this.tied.get(a) ?? []) if (m.other === b) out.push({ ...m.ev });
    return out;
  }
}

/**
 * Person-to-person ties from public data that make someone known (strongest first): both contribute to a small GitHub repo, follow each
 * other on GitHub, are public members of a small GitHub org, worked at the same company at overlapping dates, or were in the same program.
 * A one-way GitHub follow ('follows') is not one of them.
 */
export const TIE_KINDS = new Set(['collaborator', 'mutual_follow', 'same_org', 'coworker', 'classmate', 'post_mention']);
const TIE_RANK = ['collaborator', 'coworker', 'post_mention', 'mutual_follow', 'classmate', 'same_org'];

/** An event with this many attendees or more is "a big room": sharing it is not knowing someone. */
export const SMALL_EVENT_MAX = 60;
const HERE = "You're here now";

/**
 * Attendee count per event (hosts not counted). Devpost hackathon pages only show a sample of their people in our graph, so any event
 * whose page is on devpost.com counts as a big room whatever we have loaded.
 */
function attendeeCounts(g: Graph): Map<string, number> {
  const c = new Map<string, number>();
  for (const e of g.edges) if (e.kind === 'attended' && e.dst.kind === 'event' && e.src.kind === 'person' && e.src.id in g.people) c.set(e.dst.id, (c.get(e.dst.id) ?? 0) + 1);
  for (const ev of Object.values(g.events)) if (/devpost\.com/.test(ev.url)) c.set(ev.id, Math.max(c.get(ev.id) ?? 0, SMALL_EVENT_MAX));
  return c;
}

const isBig = (counts: Map<string, number>, evId: string) => (counts.get(evId) ?? 0) >= SMALL_EVENT_MAX;

/**
 * People the owner actually knows, each with the reason: a teammate edge ("Built X together"), a confirmed link, here-now at the same
 * event, host of a small event the owner attended, or two or more shared SMALL events (under SMALL_EVENT_MAX attendees, never a Devpost
 * hackathon). Sharing big hackathons is only "crossed paths" (see crossedPaths) and never makes someone known.
 */
export function knowsWhy(input: Graph): Map<string, string> {
  const g = visible(input);
  const idx = new Index(g);
  const counts = attendeeCounts(g);
  const out = new Map<string, string>();
  const put = (id: string, why: string) => { if (id !== g.meId && !out.has(id)) out.set(id, why); };
  for (const e of idx.teammates.get(g.meId) ?? []) put(e.src.id === g.meId ? e.dst.id : e.src.id, e.evidence);
  // Public-data ties (strongest kind first), after teammates.
  for (const e of [...g.edges].filter((x) => TIE_KINDS.has(x.kind) && x.src.kind === 'person' && x.dst.kind === 'person').sort((x, y) => TIE_RANK.indexOf(x.kind) - TIE_RANK.indexOf(y.kind))) {
    if (e.src.id === g.meId) put(e.dst.id, e.evidence); else if (e.dst.id === g.meId) put(e.src.id, e.evidence);
  }
  for (const e of g.edges) {
    if (!e.confirmed || e.src.kind !== 'person' || e.dst.kind !== 'person') continue;
    if (e.src.id === g.meId) put(e.dst.id, e.evidence || 'Confirmed connection'); else if (e.dst.id === g.meId) put(e.src.id, e.evidence || 'Confirmed connection');
  }
  const hereAt = new Map<string, Set<string>>();
  for (const e of g.edges) if (e.evidence === HERE && e.src.kind === 'person' && e.dst.kind === 'event') hereAt.set(e.dst.id, (hereAt.get(e.dst.id) ?? new Set()).add(e.src.id));
  for (const [evId, ids] of hereAt) if (ids.has(g.meId) && !isBig(counts, evId)) for (const id of ids) put(id, `Here now at ${g.events[evId]?.name ?? 'the same event'}`);
  const shared = new Map<string, string[]>();
  for (const ev of idx.eventsOf.get(g.meId) ?? []) {
    if (isBig(counts, ev)) continue;
    for (const [pid, e] of idx.atEvent.get(ev)!) {
      if (pid === g.meId) continue;
      // Presence seen only in a public post is a big room: it never counts towards knowing someone.
      if (isPostPresence(e) || isPostPresence(idx.atEvent.get(ev)!.get(g.meId)!)) continue;
      const name = g.events[ev]?.name ?? 'an event';
      if (e.kind === 'hosted') put(pid, `Hosted ${name}, which you attended`);
      shared.set(pid, [...(shared.get(pid) ?? []), name]);
    }
  }
  for (const [pid, names] of shared) if (names.length >= 2) put(pid, `Both at ${names.slice(0, 2).join(' and ')}`);
  // StreetPass: a pass long enough to have talked (3 minutes or more) is knowing someone; a brief one is not (see crossedPaths).
  for (const p of [...(g.streetpass ?? [])].sort((x, y) => y.minutes - x.minutes)) if (passIsTie(p)) put(p.personId, passEvidence(p));
  return new Map([...out].filter(([id]) => id in g.people));
}

export function knows(input: Graph): Set<string> { return new Set(knowsWhy(input).keys()); }

/** Per person, how many of the same BIG events (hackathons) they were at with the owner. */
function hackathonCrossings(g: Graph): Map<string, number> {
  const idx = new Index(g);
  const counts = attendeeCounts(g);
  const n = new Map<string, number>();
  for (const ev of idx.eventsOf.get(g.meId) ?? []) {
    if (!isBig(counts, ev)) continue;
    for (const [pid, e] of idx.atEvent.get(ev)!) {
      if (pid === g.meId || isPostPresence(e) || isPostPresence(idx.atEvent.get(ev)!.get(g.meId)!)) continue;
      n.set(pid, (n.get(pid) ?? 0) + 1);
    }
  }
  return n;
}

/** Brief StreetPass passes (under 3 minutes) per person: they rank people, they never make someone known. */
function briefPasses(g: Graph): Map<string, NonNullable<Graph['streetpass']>[number]> {
  const out = new Map<string, NonNullable<Graph['streetpass']>[number]>();
  for (const p of g.streetpass ?? []) if (!passIsTie(p) && p.personId !== g.meId && !out.has(p.personId)) out.set(p.personId, p);
  return out;
}

/**
 * People who were at two or more of the same BIG events (hackathons) as the owner, or brushed past them on StreetPass:
 * a weak signal that ranks, never a tie. A brief pass adds one.
 */
export function crossedPaths(input: Graph): Map<string, number> {
  const g = visible(input);
  const n = hackathonCrossings(g);
  const brief = briefPasses(g);
  for (const pid of brief.keys()) n.set(pid, (n.get(pid) ?? 0) + 1);
  return new Map([...n].filter(([id, c]) => (c >= 2 || brief.has(id)) && id in g.people));
}

/** Evidence of a close link between two people: teammates, or both at a small event (not a big room). */
function closeEvidence(idx: Index, counts: Map<string, number>, a: string, b: string): Ev[] {
  return idx.evidence(a, b).filter((ev) => !ev.text.startsWith('Both at ') || (() => {
    for (const evId of idx.eventsOf.get(a) ?? []) if (idx.atEvent.get(evId)?.has(b) && !isPostPresence(idx.atEvent.get(evId)!.get(b)!) && !isPostPresence(idx.atEvent.get(evId)!.get(a)!) && `Both at ${idx.g.events[evId]?.name ?? 'an event'}` === ev.text && (counts.get(evId) ?? 0) < SMALL_EVENT_MAX) return true;
    return false;
  })());
}

export interface PathStep { personId: string; evidence: string; sourceUrl: string }

function pathIn(idx: Index, from: string, to: string, maxHops: number, edgeOk?: (a: string, b: string) => boolean): PathStep[] | null {
  if (!(from in idx.g.people) || !(to in idx.g.people) || from === to) return null;
  const prev = new Map<string, string>();
  let frontier = [from];
  const seen = new Set([from]);
  for (let hop = 1; hop <= maxHops && frontier.length; hop++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const nb of [...idx.neighbours(id)].sort()) {
        if (seen.has(nb) || (edgeOk && !edgeOk(id, nb))) continue;
        seen.add(nb);
        prev.set(nb, id);
        if (nb === to) {
          const ids: string[] = [];
          for (let c: string | undefined = to; c && c !== from; c = prev.get(c)) ids.unshift(c);
          return ids.map((pid, i) => {
            const best = idx.evidence(i === 0 ? from : ids[i - 1], pid).sort((a, b) => b.w - a.w || Number(a.text.startsWith('Both ')) - Number(b.text.startsWith('Both ')))[0];
            return { personId: pid, evidence: best.text, sourceUrl: best.sourceUrl };
          });
        }
        next.push(nb);
      }
    }
    frontier = next;
  }
  return null;
}

export type PathStrength = 'teammates' | 'close' | 'crowd';
/**
 * The route to prefer for an introduction: teammate links first (shortest such chain), then teammate or small-event or confirmed ties,
 * and only when neither exists any co-attendance of a big event, flagged as 'crowd'.
 */
export function strongPathBetween(input: Graph, from: string, to: string, maxHops = 3, avoid?: string): { steps: PathStep[]; strength: PathStrength } | null {
  const g = visible(input);
  const idx = new Index(g);
  const counts = attendeeCounts(g);
  const team = (a: string, b: string) => (idx.teammates.get(a) ?? []).some((e) => e.src.id === b || e.dst.id === b);
  const ok = (f: (a: string, b: string) => boolean) => (a: string, b: string) => b !== avoid && f(a, b);
  const closeOk = (a: string, b: string) => team(a, b) || closeEvidence(idx, counts, a, b).length > 0;
  const steps1 = pathIn(idx, from, to, maxHops, ok(team));
  if (steps1) return { steps: steps1, strength: 'teammates' };
  const steps2 = pathIn(idx, from, to, maxHops, ok(closeOk));
  if (steps2) return { steps: steps2, strength: 'close' };
  const steps3 = pathIn(idx, from, to, maxHops, ok(() => true));
  return steps3 ? { steps: steps3, strength: 'crowd' } : null;
}

export function pathBetween(g: Graph, from: string, to: string, maxHops = 3): PathStep[] | null {
  return pathIn(new Index(visible(g)), from, to, maxHops);
}

export interface DoorRow {
  personId: string;
  via: string | null;
  evidence: { text: string; sourceUrl: string }[];
  score: number;
}
export interface DoorAnswer { known: DoorRow[]; oneHop: DoorRow[]; outside: DoorRow[] }

const TARGET_TIE_KINDS = new Set(['attended', 'hosted', 'works_at', 'role_at']);

/** Evidence of each person's tie to a target. For persons, ties are adjacency. */
function ties(idx: Index, target: NodeRef): Map<string, Ev[]> {
  const g = idx.g;
  const out = new Map<string, Ev[]>();
  const push = (id: string, ev: Ev) => out.set(id, [...(out.get(id) ?? []), ev]);
  if (target.kind === 'person') {
    for (const nb of idx.neighbours(target.id)) for (const ev of idx.evidence(target.id, nb)) push(nb, ev);
    out.delete(target.id);
    return out;
  }
  const placeIds = new Set<string>();
  const eventIds = new Set<string>();
  if (target.kind === 'place') {
    placeIds.add(target.id);
    for (const ev of Object.values(g.events)) if (ev.placeId === target.id) eventIds.add(ev.id);
  } else {
    eventIds.add(target.id);
    const pid = (g.events[target.id] as Event | undefined)?.placeId;
    if (pid) placeIds.add(pid);
  }
  for (const e of g.edges) {
    if (e.src.kind !== 'person' || !TARGET_TIE_KINDS.has(e.kind)) continue;
    const hit = (e.dst.kind === 'place' && placeIds.has(e.dst.id)) || (e.dst.kind === 'event' && eventIds.has(e.dst.id));
    if (hit) push(e.src.id, { text: e.evidence, sourceUrl: e.sourceUrl, w: weight(e) });
  }
  return out;
}

const strip = (evs: Ev[]) => evs.map(({ text, sourceUrl }) => ({ text, sourceUrl })).filter((e, i, a) => a.findIndex((x) => x.text === e.text && x.sourceUrl === e.sourceUrl) === i);
const total = (evs: Ev[]) => evs.reduce((s, e) => s + e.w, 0);
const byScore = (a: DoorRow, b: DoorRow) => b.score - a.score || a.personId.localeCompare(b.personId);

export function computeDoor(input: Graph, target: NodeRef): DoorAnswer {
  const g = visible(input);
  const idx = new Index(g);
  const why = knowsWhy(g);
  const known = new Set(why.keys());
  const crossed = new Map([...hackathonCrossings(g)].filter(([, c]) => c >= 2));
  const brief = briefPasses(g);
  const cross = (id: string): Ev[] => {
    const c = crossed.get(id), b = brief.get(id);
    return [...(c ? [{ text: `Crossed paths at ${c} hackathons`, sourceUrl: '', w: 0.3 * c }] : []), ...(b ? [{ text: passEvidence(b), sourceUrl: '', w: 0.3 }] : [])];
  };
  const counts = attendeeCounts(g);
  const tied = ties(idx, target);
  tied.delete(g.meId);
  const answer: DoorAnswer = { known: [], oneHop: [], outside: [] };
  for (const [pid, evs] of tied) {
    if (!(pid in g.people)) continue;
    if (known.has(pid)) {
      answer.known.push({ personId: pid, via: null, evidence: strip([{ text: why.get(pid)!, sourceUrl: evs[0]?.sourceUrl ?? '', w: 0 }, ...evs]), score: total(evs) + 1 });
      continue;
    }
    let via: string | null = null;
    let viaEv: Ev[] = [];
    for (const k of [...known].sort()) {
      if (k === pid) continue;
      const shared = closeEvidence(idx, counts, k, pid);
      const strength = (x: Ev[]) => total(x) + (x.some((v) => !v.text.startsWith('Both ')) ? 10 : 0);
      if (shared.length && strength(shared) > strength(viaEv)) { via = k; viaEv = shared; }
    }
    if (via) {
      // Say plainly how this person is linked to the via person, and when that link is a different event from the door.
      const vName = g.people[via].name;
      const doorName = target.kind === 'event' ? g.events[target.id]?.name : null;
      const viaLines: Ev[] = viaEv.map((v) => v.text.startsWith('Both at ')
        ? { ...v, text: `${v.text} with ${vName}${doorName && v.text !== `Both at ${doorName}` ? ` (a different event from ${doorName})` : ''}` }
        : { ...v, text: `With ${vName}: ${v.text.charAt(0).toLowerCase()}${v.text.slice(1)}` });
      const all = [...viaLines, ...evs, ...cross(pid)];
      answer.oneHop.push({ personId: pid, via, evidence: strip(all), score: total(all) });
    } else if (g.people[pid].publicRole) {
      const path = pathIn(idx, g.meId, pid, 3);
      const ev2 = [...evs, ...cross(pid)];
      answer.outside.push({ personId: pid, via: path && known.has(path[0].personId) ? path[0].personId : null, evidence: strip(ev2), score: total(ev2) });
    }
  }
  answer.known.sort(byScore);
  answer.oneHop.sort(byScore);
  answer.outside.sort((a, b) => Number(b.via !== null) - Number(a.via !== null) || byScore(a, b));
  return answer;
}

export function connectionsOf(input: Graph, node: NodeRef): Edge[] {
  const g = visible(input);
  return g.edges.filter((e) => (e.src.kind === node.kind && e.src.id === node.id) || (e.dst.kind === node.kind && e.dst.id === node.id));
}

export interface SharedHistory {
  events: { eventId: string; name: string; startsAt: string | null; placeName: string | null; sourceUrl: string }[];
  projects: { title: string; sourceUrl: string }[];
  lastSeen: { eventId: string; name: string; startsAt: string; placeName: string | null } | null;
  /** People both sides are tied to directly (built with, met, a public tie). Event co-attendance never counts here. */
  mutual: string[];
  /** How many more people both sides were only at events with (not "known"). Event lengths are never time spent together, so there is no hours field. */
  eventMutual: number;
}

export function durationLabel(hours: number): string | null {
  if (!(hours > 0)) return null;
  if (hours < 48) return `about ${Math.max(1, Math.round(hours))} ${Math.round(hours) === 1 ? 'hour' : 'hours'}`;
  const d = Math.round(hours / 24);
  return `about ${d} days`;
}

export function sharedHistory(input: Graph, a: string, b: string): SharedHistory {
  const g = visible(input);
  const idx = new Index(g);
  const placeName = (ev: Event) => (ev.placeId ? g.places[ev.placeId]?.name ?? null : null);
  const events: SharedHistory['events'] = [];
  for (const evId of idx.eventsOf.get(a) ?? []) {
    const mine = idx.atEvent.get(evId)!.get(a)!;
    const theirs = idx.atEvent.get(evId)!.get(b);
    const ev = g.events[evId];
    if (!theirs || !ev) continue;
    events.push({ eventId: evId, name: ev.name, startsAt: ev.startsAt, placeName: placeName(ev), sourceUrl: mine.sourceUrl || ev.url });
  }
  events.sort((x, y) => (y.startsAt ? Date.parse(y.startsAt) : -Infinity) - (x.startsAt ? Date.parse(x.startsAt) : -Infinity));
  const projects: SharedHistory['projects'] = [];
  const seen = new Set<string>();
  for (const e of idx.teammates.get(a) ?? []) {
    if (!(e.src.id === b || e.dst.id === b) || seen.has(e.sourceUrl)) continue;
    seen.add(e.sourceUrl);
    projects.push({ title: e.evidence.match(/"([^"]+)"/)?.[1] ?? e.evidence, sourceUrl: e.sourceUrl });
  }
  const dated = events.find((e) => e.startsAt);
  // mutual: the one "people you both know" definition (mutualPeople); eventMutual: people both were only at events with
  const mutual = mutualPeople(input, a, b);
  const na = idx.neighbours(a), nb = idx.neighbours(b);
  const eventMutual = [...na].filter((x) => nb.has(x) && x !== a && x !== b && !mutual.includes(x)).length;
  return {
    events,
    projects,
    lastSeen: dated ? { eventId: dated.eventId, name: dated.name, startsAt: dated.startsAt!, placeName: dated.placeName } : null,
    mutual,
    eventMutual,
  };
}

/** People with a direct tie to a person: teammates, the public-data ties (TIE_KINDS) and confirmed links. Never shared events alone. */
function strongTies(g: Graph, id: string): Set<string> {
  const out = new Set<string>();
  for (const e of g.edges) {
    if (e.src.kind !== 'person' || e.dst.kind !== 'person' || e.src.id === e.dst.id) continue;
    if (e.kind !== 'teammate' && !TIE_KINDS.has(e.kind) && !e.confirmed) continue;
    if (e.src.id === id) out.add(e.dst.id); else if (e.dst.id === id) out.add(e.src.id);
  }
  return out;
}

/**
 * "People you both know": the one definition every count uses (chat, intro cards, the person page). For the owner, the people they know
 * (knowsWhy); for anyone else, their direct ties (teammates, public-data ties, confirmed links). Sharing a big event is not knowing someone.
 */
const knownCache = new WeakMap<Graph, { g: Graph; known: Set<string> }>();
export function mutualPeople(input: Graph, a: string, b: string): string[] {
  let c = knownCache.get(input);
  if (!c) { const vg = visible(input); c = { g: vg, known: new Set(knowsWhy(vg).keys()) }; knownCache.set(input, c); }
  const { g, known } = c;
  const side = (id: string) => (id === g.meId ? known : strongTies(g, id));
  const sa = side(a), sb = side(b);
  return [...sa].filter((x) => sb.has(x) && x !== a && x !== b && x !== g.meId && x in g.people).sort();
}

/** The size of a person's network: the people on their map (the session graph), not counting themselves. One definition for chat, status and the briefing. */
export function networkSize(g: Graph): number {
  return Object.keys(g.people).filter((id) => id !== g.meId).length;
}
