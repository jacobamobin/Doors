import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appearancesOf, revealOrder, sliceGraph } from '../state/appearances';

const person = (id: string) => ({ id, name: id }) as never;
const ev = (id: string, startsAt: string | null, lat: number | null, lng: number | null, placeId: string | null = null) => ({ id, name: id, startsAt, lat, lng, placeId }) as never;
const edge = (p: string, kind: string, k: 'event' | 'place', d: string) => ({ id: `${p}${d}`, src: { kind: 'person', id: p }, dst: { kind: k, id: d }, kind, evidence: '', sourceUrl: '', confidence: 1, confirmed: false }) as never;

const g = {
  meId: 'me',
  people: { me: person('me'), a: person('a'), b: person('b'), c: person('c') },
  events: { e1: ev('e1', '2026-01-01', 43.65, -79.38), e2: ev('e2', '2026-06-01', 43.7, -79.4), e3: ev('e3', null, null, null), e4: ev('e4', '2026-03-01', null, null, 'p1') },
  places: { p1: { id: 'p1', name: 'p1', lat: 43.66, lng: -79.39 }, p2: { id: 'p2', name: 'p2', lat: 43.8, lng: -79.2 } },
  edges: [edge('a', 'attended', 'event', 'e1'), edge('a', 'hosted', 'event', 'e2'), edge('a', 'attended', 'event', 'e3'), edge('a', 'attended', 'event', 'e4'), edge('a', 'works_at', 'place', 'p1'), edge('a', 'works_at', 'place', 'p2'),
    edge('b', 'attended', 'event', 'e2'), edge('c', 'attended', 'event', 'e1'), edge('c', 'attended', 'event', 'e2')],
} as never;

test('appearances come only from real edges with a position, newest first, no repeats', () => {
  const list = appearancesOf(g, 'a');
  // e3 has no position and p1 is already the venue of e4
  assert.deepEqual(list.map((x) => x.ref.id), ['e2', 'e4', 'e1', 'p2']);
});

test('people reach the map nearest first, rooms before people', () => {
  const origin = { lat: 43.65, lng: -79.38 };
  const order = revealOrder(g, origin, ['b', 'a', 'e1', 'c', 'me']);
  assert.deepEqual(order.slice(0, 1), ['e1']);
  // a and c both stand at e1 (0 m), b only at e2 (further)
  assert.deepEqual(order.slice(1, 4), ['a', 'c', 'b']);
});

test('a slice keeps the nearest people and what they link to', () => {
  const s = sliceGraph(g, { lat: 43.65, lng: -79.38 }, 1);
  assert.deepEqual(Object.keys(s.people).sort(), ['a', 'me']);
  assert.ok(s.events['e1']);
});
