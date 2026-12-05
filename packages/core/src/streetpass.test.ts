import { describe, expect, test } from 'vitest';
import type { Edge, Graph, NodeRef, Person } from './types';
import { computeDoor, crossedPaths, knows, knowsWhy, strongPathBetween } from './graph';
import { passEvidence, strengthOf, type GraphPass } from './passrule';
import { followUpText, FOLLOWUP_RE, STREETPASS_RE } from './chatstreetpass';
import { routeOf } from './route';

const person = (id: string, o: Partial<Person> = {}): Person => ({
  id, name: id, photoUrl: null, headline: null, devpost: null, github: null, lumaId: null, x: null,
  instagram: null, email: null, site: null, publicRole: null, confidence: 0.9, hidden: false, ...o,
});
const P = (id: string): NodeRef => ({ kind: 'person', id });
const pass = (personId: string, minutes: number, count = 1, o: Partial<GraphPass> = {}): GraphPass => ({
  personId, eventId: 'E', eventName: 'HackAI Toronto @ StanHQ', placeName: 'Stan', firstAt: '2026-12-05T01:05:00Z', lastAt: '2026-12-05T01:12:00Z', minutes, count, demo: false, ...o,
});

function graph(passes: GraphPass[], edges: Edge[] = []): Graph {
  return {
    meId: 'me',
    people: Object.fromEntries(['me', 'ana', 'bo', 'cy', 'host'].map((id) => [id, person(id, id === 'host' ? { publicRole: 'Host' } : {})])),
    events: { E: { id: 'E', name: 'HackAI Toronto @ StanHQ', kind: 'hackathon', url: 'https://lu.ma/hackai', startsAt: '2026-12-05T01:00:00Z', endsAt: '2026-12-07T01:00:00Z', lat: 43.64, lng: -79.37, placeId: null } },
    places: {},
    edges,
    streetpass: passes,
  };
}

describe('StreetPass strength', () => {
  test('under 3 minutes is brief, 3 to 20 talked, more or repeated hung out', () => {
    expect(strengthOf(0.5, 1)).toBe('brief');
    expect(strengthOf(2.9, 2)).toBe('brief');
    expect(strengthOf(2, 4)).toBe('brief'); // repeats alone are not a conversation
    expect(strengthOf(3, 1)).toBe('talked');
    expect(strengthOf(20, 2)).toBe('talked');
    expect(strengthOf(20.5, 1)).toBe('hung out');
    expect(strengthOf(8, 3)).toBe('hung out');
  });
  test('evidence names the event, the day and the minutes', () => {
    expect(passEvidence(pass('ana', 12))).toBe('Crossed paths at HackAI Toronto @ StanHQ on Fri Dec 4, about 12 min (StreetPass)');
  });
});

describe('StreetPass and knows', () => {
  test('a talked or longer pass is a knows edge; a brief one is not', () => {
    const g = graph([pass('ana', 7), pass('bo', 45), pass('cy', 1.5)]);
    const k = knows(g);
    expect(k.has('ana')).toBe(true);
    expect(k.has('bo')).toBe(true);
    expect(k.has('cy')).toBe(false);
    expect(knowsWhy(g).get('ana')).toMatch(/^Crossed paths at HackAI Toronto @ StanHQ on Fri Dec 4, about 7 min \(StreetPass\)$/);
  });
  test('a brief pass only ranks: it shows as crossed paths', () => {
    const cp = crossedPaths(graph([pass('cy', 1)]));
    expect(cp.get('cy')).toBe(1);
  });
  test('an existing reason wins over a pass', () => {
    const team: Edge = { id: 't', src: P('me'), dst: P('ana'), kind: 'teammate', evidence: 'Built "X" together', sourceUrl: 'https://x', confidence: 0.9, confirmed: false };
    expect(knowsWhy(graph([pass('ana', 30)], [team])).get('ana')).toBe('Built "X" together');
  });
  test('no passes leaves knows exactly as before', () => {
    const g = graph([]);
    delete g.streetpass;
    expect(knows(g).size).toBe(0);
  });
  test('a talked pass is a route and a one-hop bridge to a door', () => {
    const hostAt: Edge = { id: 'h', src: P('host'), dst: { kind: 'event', id: 'E' }, kind: 'hosted', evidence: 'Hosted HackAI', sourceUrl: 'https://lu.ma/hackai', confidence: 0.9, confirmed: false };
    const anaHost: Edge = { id: 'ah', src: P('ana'), dst: P('host'), kind: 'teammate', evidence: 'Built "Y" together', sourceUrl: 'https://y', confidence: 0.9, confirmed: false };
    const g = graph([pass('ana', 10)], [hostAt, anaHost]);
    expect(strongPathBetween(g, 'me', 'host')?.steps.map((s) => s.personId)).toEqual(['ana', 'host']);
    const d = computeDoor(g, { kind: 'event', id: 'E' });
    expect(d.oneHop.find((r) => r.personId === 'host')?.via).toBe('ana');
    // the same pass, brief: no route through ana, no bridge
    const g2 = graph([pass('ana', 1)], [hostAt, anaHost]);
    expect(computeDoor(g2, { kind: 'event', id: 'E' }).oneHop.length).toBe(0);
  });
});

describe('StreetPass chat', () => {
  test('questions route to StreetPass and not to the demo fast paths', () => {
    for (const q of ['Who did I meet today?', 'Who did I meet at HackAI?', 'Who did I meet this week?', 'Who did I cross paths with?']) {
      expect(STREETPASS_RE.test(q)).toBe(true);
    }
    for (const q of ['Who should I meet next?', 'Who can get me into Hack the Valley X?', 'Who have I built the most with?', 'Draft a message to Aathithya']) {
      expect(STREETPASS_RE.test(q)).toBe(false);
    }
    expect(FOLLOWUP_RE.exec('Draft a follow-up to Jay Chopra')?.[1]).toBe('Jay Chopra');
    expect(routeOf('Who did I meet today?')).toBe('model'); // no other fast path claims it
  });
  test('a follow-up says "meet" only for a talked or longer pass', () => {
    const now = Date.parse('2026-12-05T20:00:00Z');
    const talked = followUpText({ eventName: 'HackAI', placeName: null, firstAt: '2026-12-05T01:05:00Z', minutes: 7, count: 1, strength: 'talked' }, 'Jay', now);
    expect(talked).toBe('Hi Jay, good to meet you at HackAI yesterday. Want to stay in touch?');
    const brief = followUpText({ eventName: 'HackAI', placeName: null, firstAt: '2026-12-05T15:00:00Z', minutes: 1, count: 1, strength: 'brief' }, 'Jay', now);
    expect(brief).not.toMatch(/\bmeet\b|\bmet\b/);
    expect(brief).toMatch(/crossed paths at HackAI today/);
  });
});
