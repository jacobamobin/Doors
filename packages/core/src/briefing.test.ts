import { describe, expect, test } from 'vitest';
import { briefingFor, briefingLead, briefingOf, MAX_DOORS, passDoor, rankDoors, SLOT_ORDER, type BriefingDeps, type Door, type Slot } from './briefing';
import type { Swarm } from './swarm';
import type { Edge, Event, Graph, Person } from './types';
import { swarmLine, swarmOf } from './swarm';
import { networkSize } from './graph';
import type { PassOut } from './streetpass';

const door = (slot: Slot, over: Partial<Door> = {}): Door => ({
  id: `${slot}:${over.title ?? slot}`, slot, kind: 'event', title: slot, why: 'evidence', tier: 'known', ask: `Ask about ${over.title ?? slot}?`, action: 'Open', ref: { kind: 'event', id: slot }, ...over,
});
const emptyGraph = { meId: 'me', people: {}, events: {}, places: {}, edges: [] } as never;

describe('briefing ranking', () => {
  test('orders doors by slot: on now, intro, hackathon, pass, company, upcoming', () => {
    const shuffled = [door('upcoming'), door('company'), door('pass'), door('now'), door('hackathon'), door('intro')];
    expect(rankDoors(shuffled).map((d) => d.slot)).toEqual([...SLOT_ORDER]);
  });
  test('keeps one door per slot, the most reachable one', () => {
    const out = rankDoors([door('intro', { title: 'far', tier: 'outside' }), door('intro', { title: 'near', tier: 'oneHop' })]);
    expect(out).toHaveLength(1);
    expect(out[0].title).toBe('near');
  });
  test('never more than six', () => {
    const many = SLOT_ORDER.flatMap((s) => [door(s, { title: `${s}1` }), door(s, { title: `${s}2` })]);
    expect(rankDoors(many).length).toBeLessThanOrEqual(MAX_DOORS);
  });
  test('never padded: a slot with no evidence gives no door, and the lead counts what is there', () => {
    const b = briefingOf(rankDoors([door('now'), door('company')]));
    expect(b.doors.map((d) => d.slot)).toEqual(['now', 'company']);
    expect(b.lead).toBe('I found 2 doors you can open right now.');
    expect(b.chips).toHaveLength(2);
    expect(b.blocks).toEqual([{ type: 'text', text: b.lead }, { type: 'doors', doors: b.doors }]);
    const none = briefingOf(rankDoors([]));
    expect(none.doors).toEqual([]);
    expect(none.blocks).toHaveLength(1);
    expect(none.lead).not.toMatch(/found \d/);
  });
  test('the same question is never offered twice', () => {
    expect(rankDoors([door('now', { ask: 'Same?' }), door('upcoming', { ask: 'Same?' })])).toHaveLength(1);
  });
  test('lead wording', () => {
    expect(briefingLead(1)).toBe('I found 1 door you can open right now.');
    expect(briefingLead(6)).toBe('I found 6 doors you can open right now.');
  });
});

describe('StreetPass door', () => {
  const now = Date.parse('2026-12-05T20:00:00Z');
  const pass = (personId: string, strength: PassOut['strength'], at: string, minutes = 30): PassOut =>
    ({ personId, name: `Person ${personId}`, eventName: 'HackAI', placeName: null, firstAt: at, lastAt: at, minutes, count: 3, strength, demo: true }) as PassOut;
  test('ignores brief passes', () => {
    expect(passDoor(emptyGraph, [pass('a', 'brief', '2026-12-05T18:00:00Z')], now)).toBeNull();
  });
  test('prefers a recent pass over an older stronger one, and marks samples', () => {
    const d = passDoor(emptyGraph, [pass('old', 'hung out', '2026-10-01T18:00:00Z', 90), pass('new', 'talked', '2026-12-05T18:00:00Z', 10)], now)!;
    expect(d.ref.id).toBe('new');
    expect(d.sample).toBe(true);
    expect(d.tier).toBe('met');
    expect(d.why).toContain('(sample pass)');
    expect(d.when).toBe('Today');
  });
});

describe('agent swarm', () => {
  const sess = '2026-12-05T10:00:00Z';
  const row = (id: string, kind: string, status: string, over: Record<string, unknown> = {}) => ({
    id, kind, status, depth: 0, dedupe_key: `${kind}:${id}`, payload: {}, locked_at: null, finished_at: null, created_at: sess, session_at: sess, url: null, people: null, events: null, next: null, ...over,
  });
  test('maps job states honestly and marks stored results as cached', () => {
    const s = swarmOf([
      row('a', 'devpost_profile', 'done', { payload: { username: 'jacobamobin' }, finished_at: '2026-12-01T00:00:00Z', people: ['p1'], next: ['devpost_project:x', 'devpost_project:y'] }),
      row('b', 'devpost_project', 'done', { dedupe_key: 'devpost_project:x', depth: 1, locked_at: '2026-12-05T10:00:01Z', finished_at: '2026-12-05T10:00:03Z', people: ['p1', 'p2'], events: ['e1'], url: 'https://devpost.com/software/x' }),
      row('c', 'devpost_project', 'running', { dedupe_key: 'devpost_project:y', depth: 1 }),
      row('d', 'web_page', 'dead', { payload: { url: 'https://www.example.com/a' } }),
      row('e', 'github_profile', 'pending'),
    ]);
    expect(s.agents.map((a) => a.status)).toEqual(['cached', 'done', 'running', 'failed', 'queued']);
    expect(s.agents[0].label).toBe('Reading Devpost: jacobamobin');
    expect(s.agents[0].found).toEqual({ people: 1, events: 0, projects: 2, links: 2 });
    expect(s.agents[1]).toMatchObject({ parentId: 'a', ms: 2000, source: 'devpost.com' });
    expect(s.agents[3].source).toBe('example.com');
    expect(s.totals).toMatchObject({ agents: 5, running: 1, queued: 1, done: 1, cached: 1, failed: 1, people: 2, events: 1, projects: 1 });
    expect(s.settled).toBe(false);
  });
  test('settled once nothing is queued, running or delivering; the stats line uses the same numbers', () => {
    const s = swarmOf([row('a', 'devpost_profile', 'done', { finished_at: '2026-12-01T00:00:00Z', people: ['p1', 'p2'], events: ['e1'] })]);
    expect(s.settled).toBe(true);
    expect(swarmLine(s.totals)).toBe('1 agent read 1 source and found 2 people and 1 event, all from pages already read and stored.');
    expect(swarmOf([]).settled).toBe(false);
    expect(swarmLine(swarmOf([]).totals)).toBeNull();
  });
});

describe('briefing on a fresh session', () => {
  const NOW = Date.parse('2026-12-05T20:00:00Z');
  const iso = (h: number) => new Date(NOW + h * 3600_000).toISOString();
  const person = (id: string, name: string, headline: string | null = null): Person => ({ id, name, photoUrl: null, headline, devpost: null, github: null, lumaId: null, x: null, instagram: null, email: null, site: null, publicRole: null, confidence: 1, hidden: false });
  const event = (id: string, name: string, kind: Event['kind'], startH: number, endH: number): Event => ({ id, name, kind, url: `https://x/${id}`, startsAt: iso(startH), endsAt: iso(endH), lat: null, lng: null, placeId: null });
  let n = 0;
  const edge = (src: string, dst: string, kind: Edge['kind'], evidence: string, dstKind: 'person' | 'event' = 'event'): Edge => ({ id: `e${n++}`, src: { kind: 'person', id: src }, dst: { kind: dstKind, id: dst }, kind, evidence, sourceUrl: '', confidence: 1, confirmed: false });
  // ids are uuids in real graphs; any string works here
  const fixture: Graph = {
    meId: 'me',
    people: { me: person('me', 'Jacob Mobin'), a: person('a', 'Aathithya Ananth'), d: person('d', 'David Vu', 'SWE Intern @ IBM') },
    events: {
      now: event('now', 'HackAI Toronto', 'hackathon', -3, 20),
      htv: event('htv', 'Hack the Valley X', 'hackathon', -24 * 60, -24 * 58),
      meet: event('meet', 'MakersLounge Meetup', 'meetup', 24 * 10, 24 * 10 + 3),
    },
    places: {},
    edges: [
      edge('me', 'now', 'attended', "You're here now"),
      edge('me', 'a', 'teammate', 'Built "Bin Buddy" together', 'person'),
      edge('a', 'd', 'teammate', 'Built "JustAStartUp" together', 'person'),
      edge('a', 'htv', 'attended', 'Submitted "Bin Buddy" to Hack the Valley X'),
      edge('me', 'meet', 'attended', 'Registered on Luma'),
    ],
  };
  const totals = (agents: number) => ({ agents, running: 0, queued: 0, done: agents, cached: 0, failed: 0, people: agents * 2, events: agents, projects: 0, sources: 3 });
  const swarm = (ready: boolean, settled: boolean, agents: number): Swarm => ({ agents: [], totals: totals(agents), ready, settled });
  test('not ready at first, then six doors with stats from the same swarm, recomputed as it settles', async () => {
    let state = swarm(false, false, 1);
    let graphReads = 0;
    const deps: BriefingDeps = {
      ready: async () => state.ready,
      swarm: async () => state,
      graph: async () => { graphReads++; return fixture; },
      passes: async () => [{ personId: 'o', name: 'Omid Torabi', eventName: 'HackAI Toronto', placeName: null, firstAt: iso(-1), lastAt: iso(-0.5), minutes: 35, count: 4, strength: 'hung out', demo: true } as PassOut],
      companies: async (ids) => (ids.includes('d') ? [{ id: 'ibm', name: 'IBM', person_id: 'd', title: 'Software Developer Intern' }] : []),
      now: () => NOW,
    };
    const sid = 'fresh-session';
    expect(await briefingFor(sid, deps)).toEqual({ ready: false, settled: false });
    expect(graphReads).toBe(0);

    state = swarm(true, false, 40);
    const b = await briefingFor(sid, deps);
    if (!b.ready) throw new Error('expected a briefing');
    expect(b.doors.map((d) => d.slot)).toEqual(['now', 'intro', 'hackathon', 'pass', 'company', 'upcoming']);
    expect(b.lead).toBe('I found 6 doors you can open right now.');
    expect(b.doors.find((d) => d.slot === 'pass')).toMatchObject({ tier: 'met', sample: true });
    expect(b.doors.find((d) => d.slot === 'company')).toMatchObject({ title: 'IBM', via: { personId: 'a' } });
    // people and events are what is on the map (networkSize), the same numbers chat and status give; agents and sources are the swarm's
    expect(b.stats).toBe(swarmLine({ ...state.totals, people: networkSize(fixture), events: Object.keys(fixture.events).length }));
    expect(b.settled).toBe(false);

    // same swarm state: served from the cache
    await briefingFor(sid, deps);
    expect(graphReads).toBe(1);
    // the swarm moved on and settled: recomputed, and the stats follow it
    state = swarm(true, true, 135);
    const c = await briefingFor(sid, deps);
    expect(graphReads).toBe(2);
    if (!c.ready) throw new Error('expected a briefing');
    expect(c.settled).toBe(true);
    expect(c.stats).toBe(swarmLine({ ...state.totals, people: networkSize(fixture), events: Object.keys(fixture.events).length }));
    expect(c.stats).toMatch(/^135 agents read 3 sources and found /);
  });
});

describe('event-based doors for a viewer with none of their own', () => {
  test('offers the event on now, a host and the next hackathon, all labelled event-based', async () => {
    const { eventDoors, briefingOf } = await import('./briefing');
    const now = Date.parse('2026-12-05T20:00:00Z');
    const ev = { id: 'ev', name: 'HackAI Toronto @ StanHQ', startsAt: '2026-12-04T23:00:00Z', endsAt: '2026-12-06T22:00:00Z', kind: 'hackathon', place: 'Stan', people: 120, hosts: [{ id: 'h1', name: 'Jay Chopra' }] };
    const city = [{ id: 'c1', name: 'Hack the Ridge 2026', startsAt: '2026-12-12T14:00:00Z', endsAt: null, hackathon: true, hosts: [{ name: 'Ridge CS', url: null }] }] as never;
    const doors = eventDoors(ev, city, now, new Set());
    expect(doors.map((d) => d.slot)).toEqual(['now', 'intro', 'upcoming']);
    expect(doors.every((d) => d.tier === 'outside' && /Event-based/.test(d.why))).toBe(true);
    expect(briefingOf(doors).lead).toMatch(/not found people you know yet/);
    expect(eventDoors({ ...ev, endsAt: '2026-12-05T00:00:00Z' }, [], now, new Set())).toEqual([]);
  });
});
