import { describe, expect, test } from 'vitest';
import { ensureLead, eventFromTeamUp, teamUpBlocks } from './teamup';
import type { Graph, Person } from './types';

const p = (id: string, name: string): Person => ({ id, name, photoUrl: null, headline: null, devpost: null, github: null, lumaId: null, x: null, instagram: null, email: null, site: null, publicRole: null, confidence: 0.9, hidden: false });
const ev = { id: 'E', name: 'HackAI Toronto @ StanHQ', kind: 'hackathon' as const, url: 'https://luma.com/hackaistan', startsAt: new Date(Date.now() - 3600_000).toISOString(), endsAt: new Date(Date.now() + 86400_000).toISOString(), lat: null, lng: null, placeId: null, attendeeCount: 88 };
const edge = (id: string, kind: 'hosted' | 'attended' | 'teammate', a: string, b: string, evidence: string, dstKind: 'person' | 'event' = 'event') => ({ id, src: { kind: 'person' as const, id: a }, dst: { kind: dstKind, id: b }, kind, evidence, sourceUrl: 'https://x/' + id, confidence: 0.9, confirmed: false });
const g: Graph = {
  meId: 'me', places: {}, events: { E: ev },
  people: Object.fromEntries([p('me', 'Jacob Mobin'), p('h1', 'Ricky Host'), p('h2', 'Sam Host'), p('t', 'Aathithya Ananth')].map((x) => [x.id, x])),
  edges: [edge('1', 'hosted', 'h1', 'E', 'Hosted'), edge('2', 'hosted', 'h2', 'E', 'Hosted'), edge('3', 'attended', 'me', 'E', 'Registered'), edge('4', 'teammate', 'me', 't', 'Built "Bin Buddy" together', 'person')],
};

describe('team-up answer', () => {
  test('resolves the event and builds a fixed structure with a code headline', () => {
    const e = eventFromTeamUp(g, 'Who should I team with at HackAI Toronto @ StanHQ?')!;
    expect(e.id).toBe('E');
    const b = teamUpBlocks(g, e);
    expect(b[0]).toEqual({ type: 'text', text: 'HackAI Toronto @ StanHQ is on now. 88 are registered but only the two hosts are named publicly, so start with people from your past hackathons.' });
    expect(b.slice(1).map((x) => (x as { title: string }).title)).toEqual(['Hosts', 'From your past hackathons']);
  });
  test('an answer whose first block is not text gets a code lead', () => {
    const blocks = ensureLead([{ type: 'people', title: 'x', people: [{ personId: 't', reason: 'r', sourceUrl: null }] }], g);
    expect(blocks[0].type).toBe('text');
    expect((blocks[0] as { text: string }).text).toContain('Aathithya');
    expect(ensureLead([{ type: 'text', text: 'hi' }], g)).toHaveLength(1);
  });
});

import { upcomingOnly } from './cityq';
describe('coming-up filter (clock fixed at Dec 5 2026)', () => {
  const now = Date.parse('2026-12-05T17:00:00Z');
  const e = (name: string, startsAt: string, endsAt: string | null) => ({ name, startsAt, endsAt });
  test('drops past and month-long runs, keeps on-now short events, sorts ascending', () => {
    const out = upcomingOnly([
      e('Future late', '2027-02-01T14:00:00Z', null), e('Past', '2026-10-17T14:00:00Z', '2026-11-01T14:00:00Z'), e('Long run', '2026-07-01T04:00:00Z', '2027-06-01T21:00:00Z'),
      e('On now', '2026-12-05T01:00:00Z', '2026-12-07T01:00:00Z'), e('Future soon', '2026-12-12T14:00:00Z', null),
    ], now);
    expect(out.map((x) => x.name)).toEqual(['On now', 'Future soon', 'Future late']);
  });
});
