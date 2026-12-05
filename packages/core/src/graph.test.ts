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
    expect(h.totalHours).toBe(36);
    expect(h.projects.length).toBe(1);
    expect(h.projects[0].title).toBe('Sourced');
  });
  test('mutual people', () => {
    expect(sharedHistory(g, 'me', 'noor').mutual).toEqual(['priya']);
  });
  test('no shared history is empty, not an error', () =>
    expect(sharedHistory(g, 'me', 'dana')).toMatchObject({ events: [], lastSeen: null, totalHours: 0 }));
  test('every row carries a source', () =>
    computeDoor(g, { kind: 'place', id: 'P' }).known.forEach((r) =>
      r.evidence.forEach((e) => expect(e.sourceUrl).toMatch(/^https?:/))));
  test('connectionsOf lists edges touching a node', () => {
    expect(connectionsOf(g, EV('E')).length).toBe(2);
    expect(connectionsOf(g, P('ghost'))).toEqual([]);
  });
});
