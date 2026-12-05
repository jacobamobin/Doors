import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fleetFromEvents, stepText } from './swarm/fleet-data';
import { eventsUntil, mockRun } from './swarm/fleet-mock';

const at = (s: number) => new Date(1_800_000_000_000 + s * 1000).toISOString();

test('fleet: no lanes in the events means no fleet', () => {
  assert.equal(fleetFromEvents([{ seq: 1, at: at(0), agent: 'devpost', status: 'running', message: 'Reading', url: null }]), null);
});

test('fleet: lanes, tool steps, findings, hand-offs and recalled tasks from the events', () => {
  const evs = [
    { seq: 1, at: at(0), slot: 1, gpu: 0, goal: 'Who judged X', tool: 'web_search', status: 'running', callId: 'a', query: 'X judges' },
    { seq: 2, at: at(1), slot: 1, gpu: 0, goal: 'Who judged X', tool: 'web_search', status: 'done', callId: 'a', ms: 900, tokens: { in: 100, out: 20 } },
    { seq: 3, at: at(2), slot: 1, goal: 'Who judged X', tool: 'fetch_url', status: 'done', url: 'https://www.devpost.com/x', tokens: 50 },
    { seq: 4, at: at(3), slot: 1, goal: 'Who judged X', tool: 'save_finding', status: 'done', finding: { claim: 'A judged X', quote: 'A, judge', source: 'https://devpost.com/x', verified: true, newPerson: true } },
    { seq: 5, at: at(4), slot: 70, goal: 'Profile A', fromSlot: 1, tool: 'web_search', status: 'running', query: 'A' },
    { seq: 6, at: at(4), slot: 3, goal: 'Old page', recalled: true, tool: 'recall', status: 'done', ms: 5 },
    { seq: 7, at: at(5), slot: 3, tool: 'done', final: true, recalled: true },
    { seq: 8, at: at(5), slot: 'bad' },
    null,
  ];
  const f = fleetFromEvents(evs, { endsAt: 123 })!;
  assert.equal(f.width, 70); // drawn from the data, not a fixed number
  assert.equal(f.agents.length, 70);
  assert.equal(f.agents[69].gpu, 1); // 64 per GPU unless the events say otherwise
  const a = f.agents[0];
  assert.equal(a.steps, 3);
  assert.equal(a.cur!.steps[0].ms, 900);
  assert.equal(a.cur!.steps[0].status, 'done');
  assert.equal(a.cur!.steps[1].host, 'devpost.com');
  assert.equal(a.verified, 1);
  assert.equal(a.state, 'save');
  assert.equal(f.totals.searches, 2);
  assert.equal(f.totals.fetches, 1);
  assert.equal(f.totals.tokensIn, 100);
  assert.equal(f.totals.tokens, 170);
  assert.equal(f.totals.verified, 1);
  assert.equal(f.totals.newPeople, 1);
  assert.deepEqual(f.handoffs.map((h) => [h.from, h.to]), [[1, 70]]);
  assert.equal(f.agents[2].state, 'recalled');
  assert.equal(f.agents[2].cur!.steps[0].ms, null); // recalled: no duration
  assert.equal(f.agents[69].state, 'search');
  assert.equal(f.totals.active, 2);
  assert.equal(stepText(f.agents[69].last!), 'searching “A”');
  assert.equal(f.endsAt, 123);
  assert.equal(new Set(f.ticker.map((t) => t.key)).size, f.ticker.length);
});

test('fleet: the mock run fills 128 lanes over two GPUs', () => {
  const run = mockRun(1_800_000_000_000);
  const f = fleetFromEvents(eventsUntil(run, run.start + 30_000), { width: run.width, endsAt: run.endsAt })!;
  assert.equal(f.width, 128);
  assert.equal(f.gpus, 2);
  assert.ok(f.totals.active > 60);
  assert.ok(f.totals.searches > 0 && f.totals.findings > 0);
});
