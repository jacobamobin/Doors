// The live "type a stranger's name" flow: held people in the picker, the picker's end state, and the chat agreeing with the home cards.
import { describe, expect, test } from 'vitest';
import { cardText, heldCards, heldSubtitle, mergeHeld, type Candidate, type HeldRow } from './candidates';
import { candidateState } from './sessions';
import { eventEnded, eventIsOn } from './eventtime';
import { companyPhrase } from './route';
import { companyRoutes } from './companydb';
import { bestRoute } from './connect';
import { homeEventLine } from './chat';
import type { Edge, Graph, Person } from './types';

const row = (over: Partial<HeldRow>): HeldRow => ({ id: 'x', name: 'Ricky Patel', devpost: null, github: null, photo_url: null, headline: null, source_url: null, links: [], ties: 0, ev_name: null, ev_home: false, ...over });
const web = (id: string, over: Partial<Candidate> = {}): Candidate => ({ id, name: 'Ricky Patel', photoUrl: null, headline: null, devpost: null, github: null, sources: [], ...over });

describe('held people in the picker', () => {
  test('the person tied to the home event comes first, with role and event as the subtitle', () => {
    const cards = heldCards('Ricky Patel', [
      row({ id: 'p1', ties: 40, devpost: 'rickyp', ev_name: 'Hack the North 2026' }),
      row({ id: 'p2', ties: 7, headline: 'Head of Engineering @ Stan', ev_name: 'HackAI Toronto @ StanHQ', ev_home: true }),
      row({ id: 'p3', ties: 90 }),
    ]);
    expect(cards.map((c) => c.personId)).toEqual(['p2', 'p1', 'p3']);
    expect(cards[0].headline).toBe('Head of Engineering @ Stan · HackAI Toronto');
    expect(cards[0].id).toBe('person:p2');
  });
  test('same-name people stay separate cards; a name that does not contain every typed word is left out', () => {
    const cards = heldCards('David Chen', [row({ id: 'a', name: 'David Chen', devpost: 'dvychen' }), row({ id: 'b', name: 'David Chen', devpost: 'dzkchen' }), row({ id: 'c', name: 'David Patel' })]);
    expect(cards.map((c) => c.id)).toEqual(['devpost:dvychen', 'devpost:dzkchen']);
  });
  test('a bare place gives way to the event, and an earlier edition says its year', () => {
    expect(heldSubtitle('toronto', 'HackAI Toronto @ StanHQ', '2026-12-05', true)).toBe('HackAI Toronto');
    expect(heldSubtitle(null, 'UofTHacks X', '2023-01-20', false, Date.parse('2026-12-06'))).toBe('UofTHacks X 2023');
  });
  test('held first, then web cards that are not the same profile, then "None of these"', () => {
    const held = [web('person:p2', { personId: 'p2', github: 'omidtorabi' })];
    const found = [web('github:omidtorabi', { github: 'omidtorabi' }), web('devpost:rickyp', { devpost: 'rickyp', headline: '# Hi, I\'m **Ricky** 👋' }), web('empty', { empty: true })];
    const out = mergeHeld('Ricky Patel', held, found);
    expect(out.map((c) => c.id)).toEqual(['person:p2', 'devpost:rickyp', 'empty']);
    expect(out[1].headline).toBe("Hi, I'm Ricky 👋");
  });
  test('card text: markdown out, links keep their words', () => {
    expect(cardText('# Hi, I\'m Omid 👋')).toBe("Hi, I'm Omid 👋");
    expect(cardText('Building [Doors](https://x.dev) at `Stan`')).toBe('Building Doors at Stan');
    expect(cardText('  ')).toBeNull();
  });
});

describe('the picker never hangs on "Still looking"', () => {
  const name = 'David Chen';
  const held = [web('person:p', { personId: 'p', name })];
  test('a finished lookup is final, even one stored as partial', () => {
    const r = candidateState({ name, job: { status: 'done', result: { data: { candidates: [web('devpost:x', { devpost: 'x', name })], partial: true } as never } }, ageMs: 500_000, held });
    expect(r.stillLooking).toBeUndefined();
    expect(r.candidates.map((c) => c.id)).toEqual(['person:p', 'devpost:x', 'empty']);
  });
  test('a running lookup is still looking only until the cap, and held people show at once', () => {
    expect(candidateState({ name, job: { status: 'running' }, ageMs: 3000, held: [] })).toEqual({ status: 'pending', candidates: [] });
    expect(candidateState({ name, job: { status: 'running' }, ageMs: 3000, held }).stillLooking).toBe(true);
    const past = candidateState({ name, job: { status: 'pending' }, ageMs: 13_000, held: [] });
    expect(past.status).toBe('ready');
    expect(past.stillLooking).toBeUndefined();
    expect(past.candidates.every((c) => c.empty)).toBe(true);
  });
  test('a dead or missing lookup is a final list too', () => {
    expect(candidateState({ name, job: { status: 'dead' }, ageMs: 1000, held: [] }).stillLooking).toBeUndefined();
    expect(candidateState({ name, job: null, ageMs: 1000, held: [] }).status).toBe('ready');
  });
});

describe('one on-now rule for the card and the chat', () => {
  const now = Date.parse('2026-12-06T18:00:00Z');
  const hackai = { name: 'HackAI Toronto @ StanHQ', startsAt: '2026-12-05T01:00:00Z', endsAt: '2026-12-07T01:00:00Z', kind: 'hackathon', place: 'Stan HQ' };
  test('on now, ended, undated', () => {
    expect(eventIsOn(hackai, now)).toBe(true);
    expect(eventEnded(hackai, now)).toBe(false);
    expect(eventEnded({ startsAt: '2025-06-21T16:00:00Z', endsAt: null, kind: 'hackathon' }, now)).toBe(true);
    expect(eventEnded({ startsAt: null, endsAt: null, kind: 'meetup' }, now)).toBe(false);
  });
  test('the chat is told the home event is on now', () => {
    expect(homeEventLine(hackai, now)).toMatch(/ON NOW/);
    expect(homeEventLine({ ...hackai, endsAt: '2026-12-06T01:00:00Z' }, now)).toMatch(/has ended/);
  });
});

describe('company and route answers agree with the home cards', () => {
  test('"Who can I reach at X?" is a company question', () => {
    expect(companyPhrase('Who can I reach at Bank of Montreal?')).toBe('Bank of Montreal');
  });
  const person = (id: string, name: string): Person => ({ id, name, photoUrl: null, headline: null, devpost: null, github: null, lumaId: null, x: null, instagram: null, email: null, site: null, publicRole: null, confidence: 1, hidden: false });
  let n = 0;
  const tie = (a: string, b: string, kind: Edge['kind'], evidence: string): Edge => ({ id: `e${n++}`, src: { kind: 'person', id: a }, dst: { kind: 'person', id: b }, kind, evidence, sourceUrl: 'https://devpost.com/software/x', confidence: 1, confirmed: false });
  const g: Graph = {
    meId: 'me',
    people: { me: person('me', 'Me'), dev: person('dev', 'Dev Patel'), anya: person('anya', 'Anya Popova'), vidhi: person('vidhi', 'Vidhi Kalal'), abrar: person('abrar', 'Abrar Ahmad') },
    events: {}, places: {},
    edges: [
      tie('me', 'dev', 'teammate', 'Built "Bin Buddy" together'),
      tie('me', 'anya', 'collaborator', 'Collaborated on GitHub'),
      tie('dev', 'vidhi', 'teammate', 'Built "Ledger" together'),
      tie('anya', 'vidhi', 'teammate', 'Built "Other" together'),
      tie('dev', 'abrar', 'teammate', 'Built "Atlas" together'),
      tie('anya', 'abrar', 'collaborator', 'Collaborated on GitHub'),
    ],
  } as Graph;
  test('one hop at a company goes through the strongest tie (the card and the chat use companyRoutes)', () => {
    expect(companyRoutes(g).viaOf.get('vidhi')?.via).toBe('dev');
  });
  test('the best route to a person is the teammate chain', () => {
    expect(bestRoute(g, 'abrar')?.steps[0].personId).toBe('dev');
  });
});
