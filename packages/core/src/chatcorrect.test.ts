import { describe, expect, test } from 'vitest';
import type { Edge, EdgeKind, Graph, NodeRef, Person } from './types';
import { contextOf, followUpAnswer, nameInto, resolveFollowUp, strongestTies, tiesBetween } from './chatfollow';
import { mutualPeople, networkSize, sharedHistory } from './graph';
import { asYou, degender, dropJargon, supported, verifyAnswer } from './polish';
import { datedStatus, employmentOf, isLocationLike, rolePhrase } from './employment';
import { companyPhrase, routeOf } from './route';
import { onePerPerson } from './chatstreetpass';
import { torontoRange } from './cityq';
import { eventFromTeamUp } from './teamup';
import type { PassOut } from './streetpass';
import type { Answer } from './blocks';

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

function fixture(): Graph {
  const people = Object.fromEntries([
    person('me', { name: 'Jacob Mobin' }), person('sam', { name: 'Sam Lee' }), person('ria', { name: 'Ria Shah' }),
    person('ben', { name: 'Ben Ode' }), person('zoe', { name: 'Zoe Park' }), person('far', { name: 'Far Away' }),
  ].map((p) => [p.id, p]));
  return {
    meId: 'me',
    people,
    places: {},
    events: {
      E: { id: 'E', name: 'HackAI Toronto', kind: 'hackathon', url: 'https://e', startsAt: '2026-12-05T01:00:00Z', endsAt: '2026-12-06T20:00:00Z', lat: null, lng: null, placeId: null },
    },
    edges: [
      edge('teammate', P('me'), P('sam'), 'Built "Parallax" together'),
      edge('collaborator', P('me'), P('ria'), 'Both contributed to repo x/y'),
      edge('mutual_follow', P('me'), P('ben'), 'Follow each other on GitHub'),
      edge('teammate', P('sam'), P('ria'), 'Built "Other" together'),
      edge('attended', P('me'), EV('E'), 'Registered'),
      edge('attended', P('sam'), EV('E'), 'Registered'),
      edge('attended', P('zoe'), EV('E'), 'Registered'),
      edge('attended', P('far'), EV('E'), 'Registered'),
    ],
  } as Graph;
}

describe('conversation context', () => {
  test('a person page answers "what do they do" about that person', () => {
    const g = fixture();
    const r = resolveFollowUp('hey what do they do', g, null, { kind: 'person', id: 'sam' }, true)!;
    expect(r.refs).toEqual([{ kind: 'person', id: 'sam' }]);
    expect(r.text).toBe('hey what does Sam Lee do');
  });
  test('"draft them a message" on a person page is a draft to that person', () => {
    const r = resolveFollowUp('draft them a message', fixture(), null, { kind: 'person', id: 'ria' }, true)!;
    expect(r.text).toBe('Draft a message to Ria Shah');
  });
  test('"show them on the map" after a list means everyone listed', () => {
    const r = resolveFollowUp('show them on the map', fixture(), { people: ['sam', 'ria', 'ben'] }, null)!;
    expect(r.refs.map((x) => x.id)).toEqual(['sam', 'ria', 'ben']);
    expect(r.plural).toBe(true);
  });
  test('the last answer\'s subject wins over its other people for "he"; a newer page wins over both', () => {
    const g = fixture();
    expect(resolveFollowUp('what has he built', g, { people: ['ria', 'sam'], subject: 'sam' }, null)!.refs[0].id).toBe('sam');
    expect(resolveFollowUp('what has he built', g, { people: ['ria', 'sam'], subject: 'sam' }, { kind: 'person', id: 'ben' }, true)!.refs[0].id).toBe('ben');
  });
  test('"when is it" names the event from the last answer; "is there food" is not a reference', () => {
    const g = fixture();
    expect(resolveFollowUp('when is it', g, { events: ['E'] }, null)!.text).toBe('when is HackAI Toronto');
    expect(resolveFollowUp('is there anyone new', g, { events: ['E'] }, null)).toBeNull();
  });
  test('"who do we both know" and "how are we connected" on a person page', () => {
    const g = fixture();
    expect(resolveFollowUp('who do we both know?', g, null, { kind: 'person', id: 'sam' }, true)!.text).toBe('Mutual connections with Sam Lee');
    expect(resolveFollowUp('how are we connected', g, null, { kind: 'person', id: 'sam' }, true)!.text).toBe('How do I know Sam Lee?');
  });
  test('"the first one" and "the last one" pick rows of the last list', () => {
    const g = fixture();
    const ctx = { people: ['ria', 'sam', 'ben'] };
    expect(resolveFollowUp('draft a message to the first one', g, ctx, null)!.text).toBe('draft a message to Ria Shah');
    expect(resolveFollowUp('how do I know the last one?', g, ctx, null)!.refs[0].id).toBe('ben');
  });
  test('nothing to resolve: null', () => {
    expect(resolveFollowUp('who should I meet', fixture(), null, null)).toBeNull();
  });
  test('nameInto fixes the verb', () => {
    expect(nameInto('how do I know them', 'Sam Lee')).toBe('how do I know Sam Lee');
    expect(nameInto('where are they from', 'Sam Lee')).toBe('where is Sam Lee from');
  });
  test('contextOf puts the single flown-to person first as the subject', () => {
    const c = contextOf([{ type: 'people', people: [{ personId: 'ria', reason: 'x' }, { personId: 'sam', reason: 'y' }] }, { type: 'flyTo', ref: { kind: 'person', id: 'sam' } }] as never);
    expect(c.subject).toBe('sam');
    expect(c.people?.[0]).toBe('sam');
  });
});

describe('counts from one graph', () => {
  test('network size leaves out the owner', () => {
    expect(networkSize(fixture())).toBe(5);
  });
  test('mutual people are real ties, never a shared event', () => {
    const g = fixture();
    // ria is tied to both me (collaborator) and sam (teammate); zoe and far only share the event
    expect(mutualPeople(g, 'me', 'sam')).toEqual(['ria']);
    const h = sharedHistory(g, 'me', 'sam');
    expect(h.mutual).toEqual(['ria']);
    expect(h.eventMutual).toBeGreaterThanOrEqual(0);
  });
  test('tiesBetween reads every kind with its source; strongest ties exclude the owner', () => {
    const g = fixture();
    const t = tiesBetween(g, 'me', 'ria');
    expect(t.map((x) => x.kind)).toContain('collaborator');
    expect(t.every((x) => /^https?:/.test(x.sourceUrl) || x.sourceUrl === '')).toBe(true);
    const top = strongestTies(g, 3);
    expect(top[0].personId).toBe('sam');
    expect(top.some((x) => x.personId === 'me')).toBe(false);
    expect(top.some((x) => x.personId === 'zoe')).toBe(false);
  });
});

describe('code answers', () => {
  test('how two other people are connected, in the third person', async () => {
    const a = (await followUpAnswer(fixture(), 'how is Sam Lee connected to Ria Shah?', [], 's', () => {}))!;
    expect((a.blocks[0] as { text: string }).text).toBe('Sam Lee and Ria Shah built "Other" together.');
  });
  test('who knows the most people on the map leaves you out', async () => {
    const a = (await followUpAnswer(fixture(), 'Who knows the most people in my network?', [], 's', () => {}))!;
    expect((a.blocks[0] as { text: string }).text).toMatch(/^(Sam Lee|Ria Shah) is tied to the most people on your map: 1 person/);
  });
  test('people on the map by school', async () => {
    const g = fixture();
    g.people.zoe.school = 'University of Waterloo';
    const a = (await followUpAnswer(g, 'How many people in my network go to Waterloo?', [], 's', () => {}))!;
    expect((a.blocks[0] as { text: string }).text).toBe('1 person on your map names Waterloo on their public profiles.');
  });
});

describe('team-up event', () => {
  test('an ended edition on the map is not the one to team up for', () => {
    const g = fixture();
    g.events.E = { ...g.events.E, startsAt: '2025-06-21T16:00:00Z', endsAt: '2025-06-22T16:30:00Z' };
    expect(eventFromTeamUp(g, 'Who should I team up with at HackAI?')).toBeNull();
  });
});

describe('polish and verification', () => {
  test('no gendered pronouns, verbs fixed', () => {
    expect(degender('She works at Shopify and her team ships.')).toBe('They work at Shopify and their team ships.');
    expect(degender("He's building. Ask him.")).toBe("They're building. Ask them.");
    expect(degender('Who is Ricky Patel and how is he connected?')).toBe('Who is Ricky Patel and how are they connected?');
  });
  test('the user is "you" in suggestions', () => {
    expect(asYou('Who did Jacob build with?', 'Jacob Mobin')).toBe('Who did you build with?');
    expect(asYou("Show Jacob Mobin's events", 'Jacob Mobin')).toBe('Show your events');
  });
  test('jargon sentences are dropped', () => {
    expect(dropJargon('RBC is not a place in the graph. Nobody you know works there.')).toBe('Nobody you know works there.');
    expect(dropJargon('It is live now and not in your graph yet.')).toBe('It is live now and not on your map yet.');
  });
  test('a sentence with a number or name missing from the evidence is unsupported', () => {
    const ev = 'Sam Lee built Parallax with you. connectionCount 4';
    expect(supported('You built Parallax with Sam Lee.', ev)).toBe(true);
    expect(supported('You have 9 people in common with Sam Lee.', ev)).toBe(false);
    expect(supported('Sam Lee works at Google.', ev)).toBe(false);
  });
  test('verifyAnswer drops unsupported sentences and keeps a plain lead', () => {
    const a: Answer = { blocks: [{ type: 'text', text: 'Sam Lee works at Google.' }, { type: 'people', people: [{ personId: 'sam', reason: 'Met at Stripe.' }] }], followUps: [] } as never;
    const { answer, dropped } = verifyAnswer(a, 'Sam Lee', () => 'Built Parallax with you');
    expect(dropped.length).toBe(2);
    expect((answer.blocks[0] as { text: string }).text).toBe("I don't have that in your network yet.");
    expect((answer.blocks[1] as { people: { reason: string }[] }).people[0].reason).toBe('Built Parallax with you');
  });
});

describe('company doors', () => {
  const now = Date.parse('2026-12-06T12:00:00Z');
  test('dates and words decide past, current and future employment', () => {
    expect(datedStatus('Software Engineer Intern, May 2025 - Aug 2025', now)).toBe('past');
    expect(datedStatus('Jan 2026 – Present', now)).toBe('current');
    expect(employmentOf('Previously at Shopify, now at Stripe', null, 'Shopify', now)).toBe('past');
    expect(employmentOf('Incoming SWE intern at Shopify', null, 'Shopify', now)).toBe('future');
    expect(employmentOf('Engineer @Shopify', 'Engineer', 'Shopify', now)).toBe('current');
  });
  test('the role is a clean phrase, never raw evidence', () => {
    expect(rolePhrase('Data Engineer', 'RBC', 'current')).toBe('Data Engineer at RBC');
    expect(rolePhrase(null, 'RBC', 'current')).toBe('Works at RBC');
    expect(rolePhrase(null, 'RBC', 'past')).toMatch(/^Used to work at RBC/);
  });
  test('"introduce me to someone at X" and "who works at X" route to the company path', () => {
    expect(companyPhrase('Introduce me to someone at Shopify')).toBe('Shopify');
    expect(companyPhrase('who works at RBC?')).toBe('RBC');
    expect(routeOf('Introduce me to someone at Shopify')).toBe('door');
    expect(routeOf('do I know anyone at Cohere')).toBe('door');
    expect(companyPhrase('Draft an intro asking David Vu to introduce me to someone at Shopify')).toBeNull();
    expect(routeOf('Draft an intro asking David Vu to introduce me to someone at Shopify')).not.toBe('door');
  });
});

describe('StreetPass and dates', () => {
  test('each person once, strongest pass kept', () => {
    const p = (personId: string, name: string, strength: PassOut['strength'], lastAt: string) => ({ personId, name, strength, lastAt } as PassOut);
    const out = onePerPerson([p('a', 'Ricky Patel', 'brief', '2026-12-05T01:00:00Z'), p('b', 'Ricky Patel', 'talked', '2026-12-05T00:00:00Z'), p('c', 'Omid', 'brief', '2026-12-05T00:00:00Z')]);
    expect(out.map((x) => x.personId)).toEqual(['b', 'c']);
  });
  test('a location is never a role', () => {
    expect(isLocationLike('toronto', 'Toronto, Ontario')).toBe(true);
    expect(isLocationLike('Markham, Ontario, Canada')).toBe(true);
    expect(isLocationLike('Software Engineer')).toBe(false);
    expect(isLocationLike('University of Waterloo')).toBe(false);
  });
  test('an event gives its full range', () => {
    expect(torontoRange('2026-12-05T01:00:00Z', '2026-12-06T20:00:00Z')).toBe('Fri Dec 4, 8:00 p.m. to Sun Dec 6, 3:00 p.m.');
  });
});
