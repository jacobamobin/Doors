import { describe, expect, test } from 'vitest';
import { briefingLead, briefingOf, MAX_DOORS, passDoor, rankDoors, SLOT_ORDER, type Door, type Slot } from './briefing';
import { swarmLine, swarmOf } from './swarm';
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
