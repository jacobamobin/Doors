// Run: pnpm --filter web test  (plain node, types stripped; see src/dev/ts-resolve.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Edge, Graph } from '@rooms/core';
import { buildBriefing, fetchBriefing, normalizeBriefing } from './briefing';

const NOW = Date.parse('2026-12-05T18:00:00Z');
const person = (id: string, name: string) => ({ id, name, photoUrl: null, headline: null, devpost: null, github: null, lumaId: null, x: null, instagram: null, email: null, site: null, publicRole: null, confidence: 1, hidden: false });
const event = (id: string, name: string, startsAt: string, endsAt: string | null = null, kind: 'hackathon' | 'meetup' = 'hackathon') => ({ id, name, kind, url: '', startsAt, endsAt, lat: null, lng: null, placeId: null });
let n = 0;
const edge = (kind: Edge['kind'], src: [Edge['src']['kind'], string], dst: [Edge['dst']['kind'], string], evidence = ''): Edge => ({ id: 'e' + n++, kind, src: { kind: src[0], id: src[1] }, dst: { kind: dst[0], id: dst[1] }, evidence, sourceUrl: '', confidence: 1, confirmed: false });

function graph(): Graph {
  return {
    meId: 'me',
    people: { me: person('me', 'Jacob Mobin'), aa: person('aa', 'Aathithya Ananth'), dv: person('dv', 'David Vu'), jc: person('jc', 'Jay Chopra') },
    events: {
      now: event('now', 'HackAI Toronto', '2026-12-04T22:00:00Z', '2026-12-06T22:00:00Z'),
      htv: event('htv', 'Hack the Valley X', '2027-01-20T14:00:00Z'),
      old: event('old', 'Bin Buddy Hacks', '2025-03-01T14:00:00Z'),
    },
    places: { ibm: { id: 'ibm', name: 'IBM', kind: 'company', address: null, lat: 43.6, lng: -79.4, photoUrl: null, externalId: null } },
    edges: [
      edge('attended', ['person', 'me'], ['event', 'now']),
      edge('hosted', ['person', 'jc'], ['event', 'now']),
      edge('attended', ['person', 'me'], ['event', 'old']),
      edge('attended', ['person', 'aa'], ['event', 'old']),
      edge('teammate', ['person', 'me'], ['person', 'aa'], 'Built "Bin Buddy" together'),
      edge('teammate', ['person', 'aa'], ['person', 'dv'], 'Built "JustAStartUp" together'),
      edge('attended', ['person', 'aa'], ['event', 'htv']),
      edge('works_at', ['person', 'dv'], ['place', 'ibm']),
    ],
  };
}

test('fallback briefing: on-now first, then a door through someone you know, a one-hop person and a company', () => {
  const b = buildBriefing(graph(), NOW);
  assert.equal(b.source, 'local');
  assert.match(b.lead, /^Jacob, HackAI Toronto is on now\./);
  assert.deepEqual(b.doors.map((d) => d.title), ['HackAI Toronto', 'Hack the Valley X', 'David Vu', 'IBM', 'Aathithya Ananth']);
  const [on, htv, dv, ibm] = b.doors;
  assert.equal(on.ask, 'Who should I team with at HackAI Toronto?');
  assert.equal(on.tier, 'known');
  assert.deepEqual(htv.via, { personId: 'aa', name: 'Aathithya Ananth' });
  assert.equal(htv.tier, 'known');
  assert.equal(htv.ask, 'Who can get me into Hack the Valley X?');
  assert.equal(dv.tier, 'oneHop');
  assert.equal(dv.via?.name, 'Aathithya Ananth');
  assert.equal(dv.ask, 'How do I get introduced to David Vu?');
  assert.deepEqual(ibm.ref, { kind: 'place', id: 'ibm' });
  assert.equal(ibm.tier, 'outside');
});

test('fallback briefing: an empty world still speaks', () => {
  const g: Graph = { meId: 'me', people: { me: person('me', 'Ana Li') }, events: {}, places: {}, edges: [] };
  const b = buildBriefing(g, NOW);
  assert.equal(b.doors.length, 0);
  assert.match(b.lead, /^Ana, I could not find a door yet\. Paste a Luma or Devpost link/);
});

test('server briefing: bad fields are dropped, missing ones defaulted', () => {
  const b = normalizeBriefing({ lead: 'Hi', doors: [{ title: 'X', ask: 'Who?', tier: 'weird', kind: 'event', ref: { kind: 'event', id: 'x' } }, { title: 'no ask' }, null], chips: [{ label: 'a' }, { label: 'b', ask: 'b?' }] });
  assert.ok(b);
  assert.equal(b.doors.length, 1);
  assert.equal(b.doors[0].tier, 'outside');
  assert.deepEqual(b.doors[0].ref, { kind: 'event', id: 'x' });
  assert.deepEqual(b.chips, [{ label: 'b', ask: 'b?' }]);
  assert.equal(normalizeBriefing({ doors: [] }), null);
  const full = normalizeBriefing({ lead: 'L', stats: '138 agents read 16 sources.', doors: [{ id: 'pass:p', slot: 'pass', kind: 'pass', title: 'Sam', why: 'w', tier: 'outside', ask: 'Draft a follow-up to Sam', action: 'Follow up with Sam', when: 'Today', sample: true, ref: { kind: 'person', id: 'p' } }], chips: [{ label: 'Follow up with Sam', ask: 'Draft a follow-up to Sam' }, { label: 'More', ask: 'What else?' }] });
  assert.equal(full?.stats, '138 agents read 16 sources.');
  assert.deepEqual([full?.doors[0].action, full?.doors[0].when, full?.doors[0].sample], ['Follow up with Sam', 'Today', true]);
  assert.deepEqual(full?.chips, [{ label: 'More', ask: 'What else?' }]);
  assert.equal(normalizeBriefing('nope'), null);
});

test('fetchBriefing: ready, still building, or failed', async () => {
  const notFound = (async () => new Response('no', { status: 404 })) as typeof fetch;
  const broken = (async () => { throw new Error('offline'); }) as typeof fetch;
  const building = (async () => Response.json({ ready: false })) as typeof fetch;
  const ok = (async () => Response.json({ lead: 'From the server', doors: [] })) as typeof fetch;
  assert.equal(await fetchBriefing('s1', notFound), null);
  assert.equal(await fetchBriefing('s1', broken), null);
  assert.equal(await fetchBriefing('s1', building), 'pending');
  const b = await fetchBriefing('s1', ok);
  assert.equal(b !== 'pending' && b?.lead, 'From the server');
});
