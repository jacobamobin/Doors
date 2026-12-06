// The companion's opening briefing: the doors this person can open right now, found in code from
// their graph (no model), and the agenda: one ranked list of events with a reason per row.
import { sql } from './sql';
import { sessionSwarm, swarmLine, type Swarm } from './swarm';
import { sessionReadiness } from './sessions';
import { loadGraph, HERE_NOW } from './db';
import { computeDoor, knows, networkSize } from './graph';
// The stats line counts the people and events on the map (networkSize), the same numbers chat and the status counters use.
import { passesForSession, type PassOut } from './streetpass';
import { listCityEvents, type CityEvent } from './citydb';
import { torontoDate, torontoDateTime } from './cityq';
import type { Block } from './blocks';
import type { Graph, NodeRef, Event } from './types';
import { eventEnd, eventIsOn } from './eventtime';
import { bestRoute } from './connect';
import { companyRoutes, currentCompanyRows, type CompanyRow } from './companydb';

export type DoorKind = 'event' | 'person' | 'company' | 'niche' | 'pass';
/** 'met': a StreetPass pass (you crossed paths in person); its own label, "You met". */
export type DoorTier = 'known' | 'oneHop' | 'outside' | 'met';
/** One door the companion offers. `ask` is the question that opens it (send it to /api/chat); `action` is the button label. */
export interface Door {
  id: string;
  title: string;
  kind: DoorKind;
  /** One line of evidence from the graph. */
  why: string;
  via?: { personId: string; name: string };
  tier: DoorTier;
  ask: string;
  /** Button label, an action: "Find your team", "Ask Aathithya for the intro". */
  action: string;
  ref: NodeRef;
  /** Short time label when the door is about a date ("On now", "Dec 15"). */
  when?: string | null;
  /** A StreetPass sample pass (demo data): the UI must mark it. */
  sample?: boolean;
  /** Which slot found it; the order of slots is the ranking (see SLOT_ORDER). */
  slot: Slot;
}
export interface Briefing {
  /** Always true on a briefing: one is never computed before the session's graph is ready. */
  ready: true;
  /** The swarm has drained: the doors will not change any more unless the person adds something. */
  settled: boolean;
  lead: string; doors: Door[]; blocks: Block[]; chips: { label: string; ask: string }[];
  /** What the agent swarm did, from the session's real jobs: "138 agents read 16 sources and found ...". Same numbers as GET /swarm totals. */
  stats: string | null;
}
/** Before the session is ready (person picked, first agents done) there is no briefing yet: the UI keeps "Finding your doors" and asks again. */
export interface BriefingNotReady { ready: false; settled: false }

/**
 * Ranking: reachability, then timeliness. The room you are standing in comes first (on now, and you
 * are already inside), then the strongest one-hop introduction, the best hackathon door with real
 * routes, a person you crossed paths with, a company with a real route, and the next event in your
 * world. A slot with no evidence is left out; doors are never padded.
 */
export const SLOT_ORDER = ['now', 'intro', 'hackathon', 'pass', 'company', 'upcoming'] as const;
export type Slot = (typeof SLOT_ORDER)[number];
export const MAX_DOORS = 6;

const firstName = (n: string) => n.split(' ')[0];
const TIER_RANK: Record<DoorTier, number> = { known: 0, met: 1, oneHop: 1, outside: 2 };

/** Orders candidate doors by slot (reachability, then timeliness) and keeps at most one per slot and at most six. */
export function rankDoors(cands: Door[]): Door[] {
  const best = new Map<Slot, Door>();
  for (const d of cands) {
    const cur = best.get(d.slot);
    if (!cur || TIER_RANK[d.tier] < TIER_RANK[cur.tier]) best.set(d.slot, d);
  }
  const seen = new Set<string>();
  return SLOT_ORDER.flatMap((s) => (best.has(s) ? [best.get(s)!] : []))
    .filter((d) => (seen.has(d.ask) ? false : (seen.add(d.ask), true)))
    .slice(0, MAX_DOORS);
}

export function briefingLead(n: number): string {
  return n ? `${n} door${n === 1 ? '' : 's'} open.` : 'I have not found a door you can open yet. Ask me about a person, an event or a company.';
}

export function briefingOf(doors: Door[], stats: string | null = null, settled = false): Briefing {
  // Only event-based doors (a stranger at the event): say so, never as people they know.
  const eventOnly = doors.length > 0 && doors.every((d) => d.tier === 'outside' && /Event-based/.test(d.why));
  const lead = eventOnly ? `I have not found people you know yet. Here ${doors.length === 1 ? 'is a door' : `are ${doors.length} doors`} through the event you are at; more will open as the agents find your ties.` : briefingLead(doors.length);
  return {
    ready: true,
    settled,
    lead,
    doors,
    blocks: [{ type: 'text', text: lead }, ...(doors.length ? [{ type: 'doors' as const, doors }] : [])],
    chips: doors.map((d) => ({ label: d.action, ask: d.ask })),
    stats,
  };
}

// ---------------------------------------------------------------- the slots (pure, from the graph)

// the one on-now rule (eventtime.ts), shared with every chat answer
const endOf = (e: Event) => eventEnd(e);
const isOn = (e: Event, now: number) => eventIsOn(e, now);
const myEdge = (g: Graph, evId: string) => g.edges.find((x) => x.src.id === g.meId && x.dst.id === evId);

function nowDoor(g: Graph, now: number): Door | null {
  const here = g.edges.find((x) => x.src.id === g.meId && x.evidence === HERE_NOW && g.events[x.dst.id])?.dst.id;
  const ev = (here ? g.events[here] : null) ?? Object.values(g.events).find((e) => isOn(e, now) && !!myEdge(g, e.id));
  if (!ev || !isOn(ev, now)) return null;
  const hosts = g.edges.filter((x) => x.kind === 'hosted' && x.dst.id === ev.id && x.src.id in g.people).length;
  const mates = new Set(g.edges.filter((x) => x.kind === 'teammate' && (x.src.id === g.meId || x.dst.id === g.meId)).map((x) => (x.src.id === g.meId ? x.dst.id : x.src.id)));
  const bits = [ev.attendeeCount ? `${ev.attendeeCount} registered` : null, hosts ? `${hosts} host${hosts === 1 ? '' : 's'} named` : null, mates.size ? `${mates.size} past teammate${mates.size === 1 ? '' : 's'} to team with` : null].filter(Boolean);
  return { id: `now:${ev.id}`, slot: 'now', kind: 'event', title: ev.name, tier: 'known', ref: { kind: 'event', id: ev.id }, when: 'On now',
    why: `On now and you are here${bits.length ? `: ${bits.join(', ')}` : ''}.`, ask: `Who should I team with at ${ev.name}?`, action: 'Find your team' };
}

const ROLEISH = /\b(at|engineer|developer|intern|founder|co-?founder|ceo|cto|manager|scientist|designer|researcher|lead)\b/i;
const titleOf = (evidence: string) => evidence.match(/"([^"]+)"/)?.[1] ?? null;

/** The strongest one-hop introduction: someone a teammate of yours built with, whom you have not met. */
function introDoor(g: Graph): Door | null {
  const known = knows(g);
  const mateEdges = g.edges.filter((x) => x.kind === 'teammate' && x.src.kind === 'person' && x.dst.kind === 'person');
  const matesOf = (id: string) => mateEdges.filter((x) => x.src.id === id || x.dst.id === id).map((x) => ({ other: x.src.id === id ? x.dst.id : x.src.id, evidence: x.evidence }));
  const mine = matesOf(g.meId).filter((m) => g.people[m.other]);
  const cands = new Map<string, { bridges: { id: string; mine: string; theirs: string }[] }>();
  for (const m of mine) for (const t of matesOf(m.other)) {
    if (t.other === g.meId || known.has(t.other) || mine.some((x) => x.other === t.other) || !g.people[t.other]) continue;
    const c = cands.get(t.other) ?? { bridges: [] };
    if (!c.bridges.some((b) => b.id === m.other)) c.bridges.push({ id: m.other, mine: m.evidence, theirs: t.evidence });
    cands.set(t.other, c);
  }
  const score = (id: string) => cands.get(id)!.bridges.length * 10 + (ROLEISH.test(g.people[id].headline ?? g.people[id].publicRole ?? '') ? 5 : 0);
  const pick = [...cands.keys()].sort((a, b) => score(b) - score(a) || g.people[a].name.localeCompare(g.people[b].name))[0];
  if (!pick) return null;
  // the bridge is the first step of the best route (bestRoute), the same one "How do I know X?" and the intro answer give
  const route = bestRoute(g, pick);
  const bridges = cands.get(pick)!.bridges;
  const t = g.people[pick], b = bridges.find((x) => route && route.steps.length === 2 && x.id === route.steps[0].personId) ?? bridges[0], bp = g.people[b.id];
  const t1 = titleOf(b.mine), t2 = titleOf(b.theirs);
  const role = t.headline && ROLEISH.test(t.headline) ? ` (${t.headline.split(' · ')[0]})` : '';
  return { id: `intro:${pick}`, slot: 'intro', kind: 'person', title: t.name, tier: 'oneHop', ref: { kind: 'person', id: pick }, via: { personId: bp.id, name: bp.name },
    why: t1 && t2 ? `${bp.name} built "${t1}" with you and "${t2}" with ${firstName(t.name)}${role}.` : `${bp.name} is a teammate of yours and of ${firstName(t.name)}${role}.`,
    ask: `How do I get introduced to ${t.name}?`, action: `Ask ${firstName(bp.name)} for the intro` };
}

/** The hackathon door with the most real routes in (people you know, then one hop), upcoming first. */
function hackathonDoor(g: Graph, now: number, skip: string | null): Door | null {
  const rows = Object.values(g.events).filter((e) => e.kind === 'hackathon' && e.id !== skip && !isOn(e, now)).map((e) => {
    const d = computeDoor(g, { kind: 'event', id: e.id });
    return { e, k: d.known.length, h: d.oneHop.length, o: d.outside.length, upcoming: !!e.startsAt && Date.parse(e.startsAt) > now };
  }).filter((r) => r.k + r.h > 0);
  rows.sort((a, b) => Number(b.upcoming) - Number(a.upcoming) || (b.k * 3 + b.h * 2 + Math.min(b.o, 3)) - (a.k * 3 + a.h * 2 + Math.min(a.o, 3)) || (b.e.startsAt ?? '').localeCompare(a.e.startsAt ?? ''));
  const r = rows[0];
  if (!r) return null;
  const parts = [r.k ? `${r.k} ${r.k === 1 ? 'person' : 'people'} you know` : null, r.h ? `${r.h} one hop away` : null, r.o ? `${r.o} with a public role there` : null].filter(Boolean);
  const when = r.e.startsAt ? new Date(r.e.startsAt).toLocaleDateString('en-CA', { month: 'short', year: 'numeric', timeZone: 'America/Toronto' }) : null;
  return { id: `hack:${r.e.id}`, slot: 'hackathon', kind: 'event', title: r.e.name, tier: r.k ? 'known' : 'oneHop', ref: { kind: 'event', id: r.e.id }, when: r.upcoming ? when : null,
    why: `${parts.join(', ')}${r.upcoming ? '.' : `; last held ${when ?? 'before'}.`}`.replace(/^./, (c) => c.toUpperCase()),
    ask: `Who can get me into ${r.e.name}?`, action: `Open the ${r.e.name} door` };
}

const PASS_RANK = { 'hung out': 2, talked: 1, brief: 0 } as const;
/** A person you crossed paths with, worth a follow-up: the longest real moment first (never a brief pass). */
const passWhen = (at: string, now: number) => torontoDate(at) === torontoDate(new Date(now).toISOString()) ? 'Today'
  : new Intl.DateTimeFormat('en-US', { timeZone: 'America/Toronto', month: 'short', day: 'numeric' }).format(new Date(at));
export function passDoor(g: Graph, passes: PassOut[], now = Date.now()): Door | null {
  const recent = (x: PassOut) => now - Date.parse(x.lastAt ?? x.firstAt) < 3 * 86400_000;
  const p = passes.filter((x) => x.strength !== 'brief').sort((a, b) => Number(recent(b)) - Number(recent(a)) || PASS_RANK[b.strength] - PASS_RANK[a.strength] || b.minutes - a.minutes)[0];
  if (!p) return null;
  const where = p.eventName ?? p.placeName ?? 'nearby';
  return { id: `pass:${p.personId}`, slot: 'pass', kind: 'pass', title: p.name, tier: 'met', ref: { kind: 'person', id: p.personId }, sample: p.demo, when: passWhen(p.firstAt, now),
    why: `You ${p.strength === 'hung out' ? 'hung out' : 'talked'} at ${where} for about ${Math.max(1, Math.round(p.minutes))} min${p.demo ? ' (sample pass)' : ''}.`,
    ask: `Draft a follow-up to ${p.name}`, action: `Follow up with ${firstName(p.name)}` };
}

/** The next event in your world you are going to (or anyone you know is), not the one on now. */
function upcomingDoor(g: Graph, now: number, skip: string | null): Door | null {
  const known = knows(g);
  const going = (e: Event) => g.edges.filter((x) => x.dst.id === e.id && x.src.kind === 'person' && known.has(x.src.id)).length;
  const ev = Object.values(g.events).filter((e) => e.id !== skip && !!e.startsAt && Date.parse(e.startsAt) > now && (!!myEdge(g, e.id) || going(e) > 0))
    .sort((a, b) => Date.parse(a.startsAt!) - Date.parse(b.startsAt!))[0];
  if (!ev) return null;
  const mine = !!myEdge(g, ev.id), n = going(ev);
  const when = torontoDateTime(ev.startsAt, ev.endsAt)?.replace(/, \d{4}/, '') ?? null;
  return { id: `next:${ev.id}`, slot: 'upcoming', kind: 'event', title: ev.name, tier: mine || n ? 'known' : 'outside', ref: { kind: 'event', id: ev.id }, when,
    why: `${when ? `${when.replace(/\.$/, '')}. ` : ''}${mine ? 'You are on the guest list' : `${n} ${n === 1 ? 'person' : 'people'} you know ${n === 1 ? 'is' : 'are'} going`}${mine && n ? `, with ${n} ${n === 1 ? 'person' : 'people'} you know` : ''}.`,
    ask: `Who is at ${ev.name}?`, action: `See who is going` };
}

// ---------------------------------------------------------------- the company slot (one query)

/** A company with a real route in: someone you know, or a teammate's teammate, works there. Never a company with only outside people. */
// The people and the routes are the chat's company answer's own (companydb: currentCompanyRows, companyRoutes), so the card and the chat agree.
const companyRowsOf = currentCompanyRows;
async function companyDoor(g: Graph, skipPlaceNames: string[], rowsOf: (ids: string[]) => Promise<CompanyRow[]> = companyRowsOf): Promise<Door | null> {
  const { why, viaOf } = companyRoutes(g);
  const known = new Set(why.keys());
  const bridgeOf = new Map([...viaOf].map(([id, v]) => [id, { id: v.via, evidence: v.evidence }] as const));
  const ids = [...known, ...bridgeOf.keys()];
  if (!ids.length) return null;
  const rows = await rowsOf(ids);
  const skip = skipPlaceNames.map((n) => n.toLowerCase().replace(/\s+hq$/, ''));
  const by = new Map<string, { name: string; known: string[]; hop: string[]; titles: Map<string, string | null> }>();
  for (const r of rows) {
    if (skip.some((s) => r.name.toLowerCase().replace(/\s+hq$/, '') === s)) continue;
    const c = by.get(r.id) ?? { name: r.name, known: [], hop: [], titles: new Map() };
    (known.has(r.person_id) ? c.known : c.hop).push(r.person_id);
    c.titles.set(r.person_id, r.title);
    by.set(r.id, c);
  }
  const best = [...by].sort((a, b) => b[1].known.length * 3 + b[1].hop.length - (a[1].known.length * 3 + a[1].hop.length) || a[1].name.localeCompare(b[1].name))[0];
  if (!best) return null;
  const [cid, c] = best;
  const pid = c.known[0] ?? c.hop[0];
  const p = g.people[pid];
  const via = c.known.length ? null : g.people[bridgeOf.get(pid)!.id];
  const title = c.titles.get(pid);
  const who = p ? `${p.name}${title ? ` (${title})` : ''} works there` : 'someone you can reach works there';
  return { id: `company:${cid}`, slot: 'company', kind: 'company', title: c.name, tier: c.known.length ? 'known' : 'oneHop', ref: { kind: 'company', id: cid }, ...(via ? { via: { personId: via.id, name: via.name } } : {}),
    why: via && p ? `${who}; ${via.name} built with you and with ${firstName(p.name)}.` : `${who}, and you know them.`,
    ask: `Who can get me hired at ${c.name}?`, action: `Open the ${c.name} door` };
}

// ---------------------------------------------------------------- the event you are at (when you have no doors of your own)

/** The event this deployment runs at (HackAI Toronto @ StanHQ), with its hosts we hold and how many people we know are there. */
export interface AtEvent { id: string; name: string; startsAt: string | null; endsAt: string | null; kind: string; place: string | null; people: number;
  hosts: { id: string; name: string }[] }
export const HOME_EVENT = process.env.SWARM_EVENT_ID ?? '2ea644e0-23f8-49e1-876c-5641d199fbf1';
async function loadAtEvent(): Promise<AtEvent | null> {
  const db = sql();
  const [e] = await db`select e.id, e.name, e.starts_at, e.ends_at, e.kind, coalesce(pl.name, e.place_name) as place,
      (select count(distinct x.src_id) from edges x join people p on p.id = x.src_id where x.dst_id in (select id from events where id = e.id or merged_into = e.id) and x.src_kind = 'person' and not x.hidden
        and not p.hidden and not (x.evidence in ('You added this event', ${HERE_NOW}) and p.source_url like 'rooms:session:%' and p.devpost is null and p.github is null))::int as people
    from events e left join places pl on pl.id = e.place_id where e.id = ${HOME_EVENT}`;
  if (!e) return null;
  const hosts = await db`select distinct p.id, p.name from edges x join people p on p.id = x.src_id where x.kind = 'hosted' and not x.hidden and not p.hidden
    and x.dst_id in (select id from events where id = ${HOME_EVENT} or merged_into = ${HOME_EVENT}) limit 4`;
  return { id: e.id, name: e.name, startsAt: e.starts_at ? new Date(e.starts_at).toISOString() : null, endsAt: e.ends_at ? new Date(e.ends_at).toISOString() : null, kind: e.kind,
    place: e.place, people: e.people, hosts: hosts.map((h) => ({ id: h.id as string, name: h.name as string })) };
}
function cityNext(now: number) { return listCityEvents({ from: new Date(now).toISOString(), to: new Date(now + 60 * 86400_000).toISOString() }); }
let AT: { at: number; p: Promise<AtEvent | null> } | null = null;
/** The event this deployment runs at, as the home card reads it (kept a minute). The chat reads the same one. */
export const atEventCached = () => { if (!AT || Date.now() - AT.at > 60_000) AT = { at: Date.now(), p: loadAtEvent().catch(() => null) }; return AT.p; };

/**
 * Event-based doors for a viewer with none of their own: the event on now (you are at it, not people you know), one of its hosts, and the
 * next Toronto hackathon with who runs it. Tier 'outside' and said so in `why`; never a tie that is not in the data. Pure.
 */
export function eventDoors(ev: AtEvent | null, city: CityEvent[], now: number, taken: Set<Slot>): Door[] {
  const out: Door[] = [];
  const onNow = !!ev && isOn({ startsAt: ev.startsAt, endsAt: ev.endsAt, kind: ev.kind } as Event, now);
  if (ev && onNow && !taken.has('now')) {
    const hostNames = ev.hosts.map((h) => h.name);
    out.push({ id: `now:${ev.id}`, slot: 'now', kind: 'event', title: ev.name, tier: 'outside', ref: { kind: 'event', id: ev.id }, when: 'On now',
      why: `On now${ev.place ? ` at ${ev.place}` : ''}: ${ev.people} people here in our data${hostNames.length ? `, hosted by ${hostNames.slice(0, 2).join(' and ')}` : ''}. Event-based: none of them are people you know yet.`,
      ask: `Who should I meet at ${ev.name}?`, action: 'Meet people here' });
  }
  const host = ev && onNow ? ev.hosts[0] : undefined;
  if (host && !taken.has('intro')) out.push({ id: `host:${host.id}`, slot: 'intro', kind: 'person', title: host.name, tier: 'outside', ref: { kind: 'person', id: host.id },
    why: `Hosts ${ev!.name}, which is on now. Event-based: there is no tie between you in the data.`, ask: `How do I meet ${host.name}?`, action: `Meet ${firstName(host.name)}` });
  const next = city.filter((e) => e.hackathon && e.id !== ev?.id && !!e.startsAt && Date.parse(e.startsAt) > now).sort((a, b) => Date.parse(a.startsAt!) - Date.parse(b.startsAt!))[0];
  if (next && !taken.has('upcoming')) {
    const when = torontoDateTime(next.startsAt, next.endsAt)?.replace(/, \d{4}/, '') ?? null;
    const by = next.hosts.map((h) => h.name).filter(Boolean).slice(0, 2);
    out.push({ id: `next:${next.id}`, slot: 'upcoming', kind: 'event', title: next.name, tier: 'outside', ref: { kind: 'event', id: next.id }, when,
      why: `${when ? `${when.replace(/\.$/, '')}. ` : ''}The next Toronto hackathon${by.length ? `, run by ${by.join(' and ')}` : ''}. Event-based, not through people you know.`,
      ask: `Who is at ${next.name}?`, action: 'See who is going' });
  }
  return out;
}

// ---------------------------------------------------------------- briefing and agenda

/** Where a briefing reads from; tests pass their own. */
export interface BriefingDeps {
  /** Whether the session is ready (cheap: job counts only), asked first so a building session's polls stay light. */
  ready(sessionId: string): Promise<boolean>;
  /** The session's swarm: ready/settled and the totals the stats line is written from (one source for both). */
  swarm(sessionId: string): Promise<Swarm>;
  graph(sessionId: string, fresh: boolean): Promise<Graph>;
  /** Real passes; sample ones only when demo is true and there are no real ones. */
  /** The session's visitor's passes (StreetPass belongs to the visitor, not to the person picked). */
  passes(sessionId: string, demo?: boolean): Promise<PassOut[]>;
  companies(personIds: string[]): Promise<CompanyRow[]>;
  now(): number;
  /** The event on now (for a viewer with no doors of their own); tests leave it out. */
  atEvent?(): Promise<AtEvent | null>;
  city?(now: number): Promise<CityEvent[]>;
}
const DEFAULT_DEPS: BriefingDeps = {
  ready: (id) => sessionReadiness(id).then((r) => r.ready),
  swarm: (id) => sessionSwarm(id),
  graph: (id, fresh) => loadGraph(id, { fresh }),
  passes: (sessionId, demo) => (sessionId ? passesForSession(sessionId, !!demo) : Promise.resolve([])),
  companies: companyRowsOf,
  now: () => Date.now(),
  atEvent: atEventCached,
  city: cityNext,
};

export async function computeBriefing(g: Graph, now = Date.now(), stats: string | null = null, deps: Pick<BriefingDeps, 'passes' | 'companies' | 'atEvent' | 'city'> = DEFAULT_DEPS, settled = false, demo = false, sessionId = ''): Promise<Briefing> {
  const nd = nowDoor(g, now);
  const skip = nd ? nd.ref.id : null;
  const venue = skip ? g.places[g.events[skip]?.placeId ?? '']?.name : undefined;
  const [passes, co] = await Promise.all([
    g.meId ? deps.passes(sessionId, demo).catch(() => [] as PassOut[]) : Promise.resolve([] as PassOut[]),
    companyDoor(g, venue ? [venue] : [], deps.companies).catch(() => null),
  ]);
  let doors = rankDoors([nd, introDoor(g), hackathonDoor(g, now, skip), passDoor(g, passes, now), co, upcomingDoor(g, now, skip)].filter((d): d is Door => !!d));
  // Fewer than two doors of their own (a stranger at the event): add the event's own doors, labelled event-based, in the empty slots.
  if (doors.length < 2 && deps.atEvent) {
    const [ev, city] = await Promise.all([deps.atEvent().catch(() => null), (deps.city ?? cityNext)(now).catch(() => [] as CityEvent[])]);
    const taken = new Set(doors.map((d) => d.slot));
    doors = rankDoors([...doors, ...eventDoors(ev, city, now, taken).filter((d) => !doors.some((x) => x.ref.id === d.ref.id))]);
  }
  return briefingOf(doors, stats, settled);
}

/**
 * One briefing per session and per state of its swarm. The key changes whenever an agent finishes or
 * the swarm settles, so the doors are recomputed as the graph grows; nothing is cached or served before
 * the session is ready (a fresh session's first seconds would otherwise give "1 door" for a minute).
 */
const cache = new Map<string, { key: string; p: Promise<Briefing>; v?: Briefing }>();
const swarmKey = (s: Swarm) => [s.settled ? 'settled' : 'building', s.totals.agents, s.totals.done + s.totals.cached + s.totals.failed, s.totals.people, s.totals.events].join('|');

export async function briefingFor(sessionId: string, deps: BriefingDeps = DEFAULT_DEPS, demo = false): Promise<Briefing | BriefingNotReady> {
  if (!(await deps.ready(sessionId))) return { ready: false, settled: false };
  const sw = await deps.swarm(sessionId);
  if (!sw.ready) return { ready: false, settled: false };
  const key = swarmKey(sw);
  const ck = demo ? `${sessionId}|demo` : sessionId;
  const c = cache.get(ck);
  if (c && c.key === key) return c.p;
  const entry: { key: string; p: Promise<Briefing>; v?: Briefing } = {
    key,
    // A new swarm state means the graph grew: read it fresh, never from the few-second graph cache, which may predate ready.
    p: deps.graph(sessionId, true).then((g) => computeBriefing(g, deps.now(), swarmLine({ ...sw.totals, people: networkSize(g), events: Object.keys(g.events).length }), deps, sw.settled, demo, sessionId)),
  };
  entry.p.then((v) => { entry.v = v; }, () => { if (cache.get(ck) === entry) cache.delete(ck); });
  cache.set(ck, entry);
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return entry.p;
}
/** The latest briefing computed for a ready session, if any (never waits). */
export const cachedBriefing = (sessionId: string, demo = false): Briefing | null => cache.get(demo ? `${sessionId}|demo` : sessionId)?.v ?? null;

/** Chips for the end of an answer: the next door (not the one just asked about), phrased as actions. */
export function nextDoorChips(b: Briefing | null, question: string, blocks: Block[]): Block | null {
  if (!b?.doors.length) return null;
  const q = question.trim().toLowerCase();
  const mentioned = new Set<string>();
  for (const x of blocks) {
    if (x.type === 'door') mentioned.add(x.door.target.id);
    else if (x.type === 'intro') mentioned.add(x.personId);
    else if (x.type === 'path') mentioned.add(x.toId);
  }
  const d = b.doors.find((x) => x.ask.toLowerCase() !== q && !mentioned.has(x.ref.id) && !(x.title && q.includes(x.title.toLowerCase())));
  if (!d) return null;
  const r = d.ref.kind === 'person' || d.ref.kind === 'event' || d.ref.kind === 'place' ? { kind: d.ref.kind, id: d.ref.id } : null;
  const chips: { label: string; ask: string; ref: { kind: 'person' | 'event' | 'place'; id: string } | null }[] = [{ label: d.action, ask: d.ask, ref: r }];
  if (d.via && d.kind === 'person') chips.push({ label: 'Draft the ask', ask: `Draft a message to ${d.via.name} asking for an intro to ${d.title}`, ref: null });
  return { type: 'chips', title: 'Next door', chips: chips.map((c) => ({ ...c, label: c.label.slice(0, 36) })) };
}

const CALL_FOR = /judges?\s+(?:needed|wanted)|mentors?\s+(?:needed|wanted)|volunteers?\s+(?:needed|wanted)|call for (?:judges|mentors|volunteers)/i;

export interface AgendaRow {
  id: string; name: string; url: string | null; startsAt: string | null; endsAt: string | null; placeName: string | null; lat: number | null; lng: number | null;
  kind: 'hackathon' | 'event';
  /** now: on right now; world: an event in your graph; city: a Toronto tech event ranked by relevance to you. */
  group: 'now' | 'world' | 'city';
  reason: string;
  score: number;
  /** Set when the event is on your map (fly to it, ask about it). */
  ref: NodeRef | null;
  area?: string | null;
}

/** One ranked list of events: on now, then your world, then city events ranked by relevance to this person's graph, each with a reason. */
export async function computeAgenda(g: Graph, sessionId: string, now = Date.now(), limit = 40): Promise<AgendaRow[]> {
  const known = knows(g);
  const knownNames = new Map([...known].map((id) => [g.people[id]?.name.toLowerCase(), g.people[id]?.name] as const).filter(([k]) => !!k));
  const anyNames = new Set(Object.values(g.people).map((p) => p.name.toLowerCase()));
  const city = await listCityEvents({ from: new Date(now).toISOString(), to: new Date(now + 60 * 86400_000).toISOString(), sessionId }).catch(() => [] as CityEvent[]);
  const rows: AgendaRow[] = [];
  const seen = new Set<string>();
  // my interests: the tags that the events I went to carry in the city layer, plus "hackathon" when I build at them
  const iBuild = g.edges.some((x) => x.src.id === g.meId && /^Submitted "/.test(x.evidence));
  for (const e of Object.values(g.events)) {
    if (!e.startsAt || endOf(e) < now) continue;
    const on = isOn(e, now), mine = !!myEdge(g, e.id);
    const going = g.edges.filter((x) => x.dst.id === e.id && known.has(x.src.id)).length;
    const reason = on ? (mine ? 'On now, and you are here' : 'On now in your world') : mine ? 'In your world: you are on the guest list' : going ? `In your world: ${going} ${going === 1 ? 'person' : 'people'} you know ${going === 1 ? 'is' : 'are'} going` : 'In your world';
    rows.push({ id: e.id, name: e.name, url: e.url, startsAt: e.startsAt, endsAt: e.endsAt, placeName: g.places[e.placeId ?? '']?.name ?? null, lat: e.lat, lng: e.lng, kind: e.kind === 'hackathon' ? 'hackathon' : 'event', group: on ? 'now' : 'world', reason, score: (on ? 1000 : 500) + (mine ? 50 : 0) + going * 5, ref: { kind: 'event', id: e.id } });
    seen.add(e.id);
  }
  for (const e of city) {
    if (seen.has(e.id) || !e.startsAt || CALL_FOR.test(e.name)) continue;
    const start = Date.parse(e.startsAt), end = e.endsAt ? Date.parse(e.endsAt) : start + 4 * 3600_000;
    // "on now" is a room you could walk into today: started, and not a weeks-long online challenge
    const on = start <= now && end - start <= 72 * 3600_000;
    const online = e.lat == null || e.lng == null;
    const hostKnown = e.hosts.map((h) => knownNames.get(h.name.toLowerCase())).find(Boolean);
    const hostAny = !hostKnown && e.hosts.some((h) => anyNames.has(h.name.toLowerCase()));
    const days = Math.max(0, (start - now) / 86400_000);
    let score = 0;
    const why: string[] = [];
    if (e.mine) { score += 60; why.push('you are on the guest list'); }
    if (hostKnown) { score += 40; why.push(`hosted by ${hostKnown}, whom you know`); }
    else if (hostAny) { score += 15; why.push('hosted by someone in your world'); }
    if (e.hackathon) { score += iBuild ? 30 : 15; why.push(iBuild ? 'a hackathon, and you build at hackathons' : 'a hackathon'); }
    if (e.tags.includes('ai')) { score += 8; if (why.length < 2) why.push('AI'); }
    if (e.tags.includes('startup')) { score += 5; if (why.length < 2) why.push('startups'); }
    if (e.area) score -= 10;
    if (online) { score -= 12; if (why.length < 2) why.push('online'); }
    if (start <= now && !on) why.push(`running until ${new Date(end).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'America/Toronto' })}`);
    score += Math.max(0, 14 - days); // sooner is better
    const reason = (why.length ? why.slice(0, 2).join('; ') : 'Toronto tech event').replace(/^./, (c) => c.toUpperCase());
    rows.push({ id: e.id, name: e.name, url: e.url, startsAt: e.startsAt, endsAt: e.endsAt, placeName: e.placeName, lat: e.lat, lng: e.lng, kind: e.hackathon ? 'hackathon' : 'event', group: on ? 'now' : 'city', reason: on ? `On now: ${/^[A-Z][A-Z]/.test(reason) ? reason : reason.replace(/^./, (c) => c.toLowerCase())}` : reason, score: Math.round((on ? 900 : 0) + score), ref: null, area: e.area ?? null });
  }
  const groupRank = { now: 0, world: 1, city: 2 } as const;
  return rows.sort((a, b) => groupRank[a.group] - groupRank[b.group] || b.score - a.score || (a.startsAt ?? '').localeCompare(b.startsAt ?? '')).slice(0, limit);
}

