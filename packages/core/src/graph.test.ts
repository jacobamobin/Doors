import { describe, expect, test } from 'vitest';
import type { Edge, EdgeKind, Graph, NodeRef, Person } from './types';
import { computeDoor, connectionsOf, knows, pathBetween, sharedHistory, visible } from './graph';

const person = (id: string, o: Partial<Person> = {}): Person => ({
  id, name: id, photoUrl: null, headline: null, devpost: null, github: null, lumaId: null, x: null,
  instagram: null, email: null, site: null, publicRole: null, confidence: 0.9, hidden: false, ...o,
});
let n = 0;
const edge = (kind: EdgeKind, src: NodeRef, dst: NodeRef, evidence: string, o: Partial<Edge> = {}): Edge => ({
  id: `e${n++}`, src, dst, kind, evidence, sourceUrl: `https://example.com/${n}`, confidence: 0.9, confirmed: false, ...o,
});
const P = (id: string): NodeRef => ({ kind: 'person', id });
const EV = (id: string): NodeRef => ({ kind: 'event', id });
const PL = (id: string): NodeRef => ({ kind: 'place', id });

function fixture(): Graph {
  const people = Object.fromEntries([
    person('me'), person('maya'), person('priya'), person('noor'),
    person('dana', { publicRole: 'Events manager' }), person('zed'),
    person('ghost', { hidden: true }),
  ].map((p) => [p.id, p]));
  return {
    meId: 'me',
    people,
    places: { P: { id: 'P', name: 'P', kind: 'company', address: null, lat: 43.64, lng: -79.37, photoUrl: null, externalId: null } },
    events: {
      E: { id: 'E', name: 'HackAI', kind: 'hackathon', url: 'https://hackai.example/e', startsAt: '2026-12-05T09:00:00Z',
        endsAt: '2026-12-06T21:00:00Z', lat: 43.64, lng: -79.37, placeId: 'P' },
      E0: { id: 'E0', name: 'Old Jam', kind: 'hackathon', url: 'https://hackai.example/e0', startsAt: '2025-06-01T09:00:00Z',
        endsAt: null, lat: null, lng: null, placeId: null },
    },
    edges: [
      edge('teammate', P('me'), P('maya'), 'Built "Sourced" together'),
      edge('teammate', P('me'), P('priya'), 'Built "Other" together'),
      edge('teammate', P('priya'), P('noor'), 'Built "Third" together'),
      edge('teammate', P('noor'), P('dana'), 'Built "Fourth" together'),
      edge('teammate', P('me'), P('ghost'), 'Built "Ghosted" together'),
      edge('attended', P('me'), EV('E'), 'Attended HackAI'),
      edge('attended', P('maya'), EV('E'), 'Attended HackAI'),
      edge('attended', P('me'), EV('E0'), 'Attended Old Jam'),
      edge('attended', P('maya'), EV('E0'), 'Attended Old Jam'),
      edge('works_at', P('noor'), PL('P'), 'Works at P'),
      edge('works_at', P('ghost'), PL('P'), 'Works at P'),
      edge('role_at', P('dana'), PL('P'), 'Events manager at P'),
      edge('role_at', P('zed'), PL('P'), 'Staff at P'),
    ],
  };
}
const g = fixture();

describe('graph', () => {
  test('visible drops hidden people and their edges', () => {
    const v = visible(g);
    expect(v.people.ghost).toBeUndefined();
    expect(JSON.stringify(v.edges)).not.toContain('ghost');
  });
  test('visible drops low confidence people but keeps me', () => {
    const lo = fixture();
    lo.people.maya.confidence = 0.5;
    lo.people.me.confidence = 0.5;
    const v = visible(lo);
    expect(v.people.maya).toBeUndefined();
    expect(v.people.me).toBeDefined();
  });
  test('knows', () => expect([...knows(g)].sort()).toEqual(['maya', 'priya']));
  test('path', () => expect(pathBetween(g, 'me', 'noor')!.map((s) => s.personId)).toEqual(['priya', 'noor']));
  test('path steps carry evidence and source', () => {
    const s = pathBetween(g, 'me', 'noor')!;
    expect(s[0].evidence).toContain('Other');
    expect(s[0].sourceUrl).toMatch(/^https?:/);
  });
  test('no path beyond max hops', () => expect(pathBetween(g, 'me', 'dana', 2)).toBeNull());
  test('default max hops is 3', () => expect(pathBetween(g, 'me', 'dana')!.length).toBe(3));
  test('door tiers', () => {
    const d = computeDoor(g, { kind: 'place', id: 'P' });
    expect(d.known.map((r) => r.personId)).toEqual(['maya']);
    expect(d.oneHop).toMatchObject([{ personId: 'noor', via: 'priya' }]);
    expect(d.outside).toMatchObject([{ personId: 'dana', via: 'priya' }]);
  });
  test('door for an event is tied through its place too', () => {
    const d = computeDoor(g, { kind: 'event', id: 'E' });
    expect(d.known.map((r) => r.personId)).toEqual(['maya']);
    expect(d.oneHop.map((r) => r.personId)).toEqual(['noor']);
  });
  test('door for a person is people adjacent to them', () => {
    const d = computeDoor(g, { kind: 'person', id: 'noor' });
    expect(d.known.map((r) => r.personId)).toEqual(['priya']);
    expect(d.outside.map((r) => r.personId)).toEqual(['dana']);
  });
  test('confirmed edges count double', () => {
    const c = fixture();
    const base = computeDoor(c, { kind: 'place', id: 'P' }).oneHop[0].score;
    c.edges.find((e) => e.kind === 'works_at' && e.src.id === 'noor')!.confirmed = true;
    expect(computeDoor(c, { kind: 'place', id: 'P' }).oneHop[0].score).toBe(base + 1);
  });
  test('no public role means not shown', () =>
    expect(JSON.stringify(computeDoor(g, { kind: 'place', id: 'P' }))).not.toContain('zed'));
  test('hidden people never appear', () =>
    expect(JSON.stringify(computeDoor(g, { kind: 'place', id: 'P' }))).not.toContain('ghost'));
  test('shared history', () => {
    const h = sharedHistory(g, 'me', 'maya');
    expect(h.events.map((e) => e.eventId)).toEqual(['E', 'E0']);
    expect(h.lastSeen).toMatchObject({ eventId: 'E', placeName: 'P' });
    expect(h).not.toHaveProperty('totalHours');
    expect(h.events[0]).not.toHaveProperty('hours');
    expect(h.projects.length).toBe(1);
    expect(h.projects[0].title).toBe('Sourced');
  });
  test('mutual people', () => {
    expect(sharedHistory(g, 'me', 'noor').mutual).toEqual(['priya']);
  });
  test('people only seen at the same events are not mutual connections', () => {
    const h = sharedHistory({ ...g, edges: [...g.edges, edge('attended', P('noor'), EV('E'), 'Attended HackAI')] }, 'me', 'maya');
    expect(h.mutual).toEqual([]);
    expect(h.eventMutual).toBe(1);
  });
  test('no shared history is empty, not an error', () =>
    expect(sharedHistory(g, 'me', 'dana')).toMatchObject({ events: [], lastSeen: null, mutual: [] }));
  test('every row carries a source', () =>
    computeDoor(g, { kind: 'place', id: 'P' }).known.forEach((r) =>
      r.evidence.forEach((e) => expect(e.sourceUrl).toMatch(/^https?:/))));
  test('connectionsOf lists edges touching a node', () => {
    expect(connectionsOf(g, EV('E')).length).toBe(2);
    expect(connectionsOf(g, P('ghost'))).toEqual([]);
  });
});

describe('who counts as known', () => {
  const base = (): Graph => ({
    meId: 'me',
    people: Object.fromEntries(['me', 'a', 'b', 'c', 'host', 'bighost', 'bigmate', 'twice', 'here', ...Array.from({ length: 69 }, (_, i) => `x${i + 1}`)].map((id) => [id, person(id)])),
    places: {},
    events: {
      BIG: { id: 'BIG', name: 'Big Jam', kind: 'hackathon', url: 'https://x/big', startsAt: null, endsAt: null, lat: null, lng: null, placeId: null },
      SMALL: { id: 'SMALL', name: 'Small Meetup', kind: 'meetup', url: 'https://x/small', startsAt: null, endsAt: null, lat: null, lng: null, placeId: null },
      TWO: { id: 'TWO', name: 'Second', kind: 'meetup', url: 'https://x/two', startsAt: null, endsAt: null, lat: null, lng: null, placeId: null },
    },
    edges: [
      edge('attended', P('me'), EV('BIG'), 'a'), edge('hosted', P('bighost'), EV('BIG'), 'a'),
      ...Array.from({ length: 70 }, (_, i) => edge('attended', P(i === 0 ? 'bigmate' : `x${i}`), EV('BIG'), 'a')),
      edge('attended', P('me'), EV('SMALL'), 'a'), edge('hosted', P('host'), EV('SMALL'), 'a'), edge('attended', P('c'), EV('SMALL'), 'a'),
      edge('attended', P('me'), EV('TWO'), 'a'), edge('attended', P('twice'), EV('TWO'), 'a'), edge('attended', P('twice'), EV('SMALL'), 'a'),
      edge('attended', P('me'), EV('SMALL'), "You're here now", { sourceUrl: 'https://x/small#here' }), edge('attended', P('here'), EV('SMALL'), "You're here now", { sourceUrl: 'https://x/small#here2' }),
      edge('teammate', P('me'), P('a'), 'Built "A" together'),
    ],
  });

  test('knowing means teammates, repeat events, here now, or hosts of small events', () => {
    const k = knows(base());
    expect(k.has('a')).toBe(true);        // teammate
    expect(k.has('twice')).toBe(true);    // two shared events
    expect(k.has('here')).toBe(true);     // here now at the same event
    expect(k.has('host')).toBe(true);     // host of a small event I attended
    expect(k.has('bigmate')).toBe(false); // only shared a big room
    expect(k.has('bighost')).toBe(false); // host of a big event
    expect(k.has('c')).toBe(false);       // one small event, not a host
  });

  test('a stranger tied to the target is one hop only through a teammate or small event', () => {
    const g2 = base();
    g2.places = { T: { id: 'T', name: 'Target', kind: 'company', address: null, lat: null, lng: null, photoUrl: null, externalId: null } };
    g2.people.b = person('b', { name: 'b' });
    g2.people.d = person('d', { publicRole: 'Founder' });
    g2.edges.push(
      edge('works_at', P('b'), PL('T'), 'Works at Target'), edge('teammate', P('a'), P('b'), 'Built "B" together'),   // b: teammate of my teammate
      edge('works_at', P('bigmate'), PL('T'), 'Works at Target'),                                                  // only a big room with me
      edge('role_at', P('d'), PL('T'), 'Founder of Target'),
    );
    const d = computeDoor(g2, { kind: 'place', id: 'T' });
    expect(d.oneHop.map((r) => r.personId)).toEqual(['b']);
    expect(d.oneHop[0].via).toBe('a');
    expect(d.known).toEqual([]);
    expect(d.outside.map((r) => r.personId)).toEqual(['d']);
    expect([...d.known, ...d.oneHop, ...d.outside].map((r) => r.personId)).not.toContain('bigmate');
  });
});

describe('knowing someone (QA: big rooms are not knowing)', () => {
  const devpost = (id: string, name: string) => ({ id, name, kind: 'hackathon' as const, url: `https://${id.toLowerCase()}.devpost.com`, startsAt: '2025-10-03T09:00:00Z', endsAt: null, lat: null, lng: null, placeId: null });
  const small = (id: string, name: string) => ({ id, name, kind: 'meetup' as const, url: `https://luma.com/${id}`, startsAt: '2025-11-03T09:00:00Z', endsAt: null, lat: null, lng: null, placeId: null });
  function g(): Graph {
    return {
      meId: 'me', places: {},
      people: Object.fromEntries([person('me'), person('mohammed', { publicRole: 'Student' }), person('aath'), person('evan'), person('judge', { publicRole: 'Judge: Engineer' })].map((p) => [p.id, p])),
      events: { HTV: devpost('HTV', 'Hack the Valley X'), UT: devpost('UT', 'UofTHacks 13'), M1: small('m1', 'Meetup One'), M2: small('m2', 'Meetup Two') },
      edges: [
        edge('attended', P('me'), EV('HTV'), 'Submitted "Mine" to Hack the Valley X'), edge('attended', P('me'), EV('UT'), 'Submitted "Red String" to UofTHacks 13'),
        edge('attended', P('mohammed'), EV('HTV'), 'Submitted "Transight" to Hack the Valley X'), edge('attended', P('mohammed'), EV('UT'), 'Submitted "Other" to UofTHacks 13'),
        edge('attended', P('aath'), EV('HTV'), 'Submitted "JustAStartUp" to Hack the Valley X'),
        edge('teammate', P('me'), P('aath'), 'Built "Bin Buddy" together'),
        edge('teammate', P('mohammed'), P('evan'), 'Built "Quava" together'), edge('attended', P('evan'), EV('HTV'), 'Submitted "Quava" to Hack the Valley X'),
        edge('role_at', P('judge'), EV('HTV'), 'Judge at Hack the Valley X: Engineer'),
      ],
    };
  }
  test('two shared big hackathons do not make someone known; they cross paths', () => {
    const k = knows(g());
    expect(k.has('aath')).toBe(true);
    expect(k.has('mohammed')).toBe(false);
    const d = computeDoor(g(), EV('HTV'));
    expect(d.known.map((r) => r.personId)).toEqual(['aath']);
    expect(d.known[0].evidence[0].text).toBe('Built "Bin Buddy" together');
    const moh = [...d.oneHop, ...d.outside].find((r) => r.personId === 'mohammed');
    expect(moh?.evidence.some((e) => e.text === 'Crossed paths at 2 hackathons')).toBe(true);
    // Evan is Mohammed's teammate, but Mohammed is not known, so he is never the "via".
    const evan = [...d.oneHop, ...d.outside].find((r) => r.personId === 'evan');
    expect(evan?.via).not.toBe('mohammed');
  });
  test('two shared small events do make someone known, with the reason first', () => {
    const x = g();
    x.edges.push(edge('attended', P('me'), EV('M1'), 'Attended Meetup One'), edge('attended', P('mohammed'), EV('M1'), 'Attended Meetup One'), edge('attended', P('me'), EV('M2'), 'Attended Meetup Two'), edge('attended', P('mohammed'), EV('M2'), 'Attended Meetup Two'));
    const d = computeDoor(x, EV('HTV'));
    const row = d.known.find((r) => r.personId === 'mohammed');
    expect(row?.evidence[0].text).toBe('Both at Meetup One and Meetup Two');
  });
});

import { strongPathBetween } from './graph';
describe('strongest route (teammates before big-room co-attendance)', () => {
  const devpost = (id: string, name: string) => ({ id, name, kind: 'hackathon' as const, url: `https://${id.toLowerCase()}.devpost.com`, startsAt: '2025-10-03T09:00:00Z', endsAt: null, lat: null, lng: null, placeId: null });
  const g = (withTeam: boolean): Graph => ({
    meId: 'me', places: {},
    people: Object.fromEntries([person('me'), person('angela'), person('aath'), person('vu')].map((p) => [p.id, p])),
    events: { HTV: devpost('HTV', 'Hack the Valley X'), SOON: devpost('SOON', 'SOON Fall') },
    edges: [
      edge('attended', P('me'), EV('SOON'), 'Submitted "A" to SOON Fall'), edge('attended', P('angela'), EV('SOON'), 'Submitted "B" to SOON Fall'),
      edge('attended', P('angela'), EV('HTV'), 'Submitted "C" to Hack the Valley X'), edge('attended', P('vu'), EV('HTV'), 'Submitted "JustAStartUp" to Hack the Valley X'),
      ...(withTeam ? [edge('teammate', P('me'), P('aath'), 'Built "Bin Buddy" together'), edge('teammate', P('aath'), P('vu'), 'Built "JustAStartUp" together')] : []),
    ],
  });
  test('prefers me -> Aathithya -> David over the crowd route through Angela', () => {
    const r = strongPathBetween(g(true), 'me', 'vu')!;
    expect(r.strength).toBe('teammates');
    expect(r.steps.map((s) => s.personId)).toEqual(['aath', 'vu']);
    expect(r.steps[0].evidence).toBe('Built "Bin Buddy" together');
  });
  test('falls back to the big-room route and says it is weak', () => {
    const r = strongPathBetween(g(false), 'me', 'vu')!;
    expect(r.strength).toBe('crowd');
    expect(r.steps.map((s) => s.personId)).toEqual(['angela', 'vu']);
  });
});

describe('one-hop rows state the via link', () => {
  const devpost = (id: string, name: string) => ({ id, name, kind: 'hackathon' as const, url: `https://${id.toLowerCase()}.devpost.com`, startsAt: '2025-10-03T09:00:00Z', endsAt: null, lat: null, lng: null, placeId: null });
  const gr = (team: boolean): Graph => ({
    meId: 'me', places: {}, events: { HTV: devpost('HTV', 'Hack the Valley X'), UT: devpost('UT', 'UofTHacks 13') },
    people: Object.fromEntries([person('me'), person('aath', { name: 'Aathithya Ananth' }), person('dc', { name: 'David Chen' })].map((p) => [p.id, p])),
    edges: [
      edge('attended', P('me'), EV('UT'), 'x'), edge('attended', P('aath'), EV('UT'), 'x'), edge('attended', P('dc'), EV('UT'), 'x'),
      edge('teammate', P('me'), P('aath'), 'Built "Bin Buddy" together'),
      edge('attended', P('dc'), EV('HTV'), 'Submitted "A second view" to Hack the Valley X'),
      ...(team ? [edge('teammate', P('aath'), P('dc'), 'Built "Red String" together')] : []),
    ],
  });
  test('teammate link to the via person is the first evidence line', () => {
    const d = computeDoor(gr(true), EV('HTV'));
    const row = d.oneHop.find((r) => r.personId === 'dc')!;
    expect(row.via).toBe('aath');
    expect(row.evidence[0].text).toBe('With Aathithya Ananth: built "Red String" together');
  });
  test('no teammate or small-event link to a known person means not one hop', () => {
    const d = computeDoor(gr(false), EV('HTV'));
    expect(d.oneHop.find((r) => r.personId === 'dc')).toBeUndefined();
  });
});
