import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventsFromLaneLines, eventsFromSwarm, fleetFromEvents, shortGoal, stepText } from './swarm/fleet-data';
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

test('fleet: core /swarm GPU rows become lanes with their tool calls', () => {
  const t0 = 1_800_000_000_000;
  const rows = [
    { id: 'a', status: 'running', slot: 5, role: 'profile', goal: "Find what is public about Ada Chen's work (projects, skills) and who they built things with.", startedAt: t0,
      steps: [{ tool: 'search_web', arg: 'Ada Chen devpost', ms: 800, ok: true, note: null }, { tool: 'fetch_page', arg: 'https://devpost.com/ada', ms: 1200, ok: true, note: null },
        { tool: 'save_finding', arg: 'tie', ms: 300, ok: true, note: 'Saved: tie Ada Chen and Bo Li' }], promptTokens: 900, completionTokens: 60 },
    { id: 'b', status: 'cached', slot: 2, role: 'event', goal: 'Find who organises, judges, speaks at, mentors and sponsors Hack X (https://lu.ma/x).', startedAt: t0, finishedAt: t0 + 10,
      steps: [{ tool: 'read_stored', arg: 'https://lu.ma/x', ms: 20, ok: true, note: null }] },
    { id: 'c', status: 'done', slot: null, steps: [] },
  ];
  const f = fleetFromEvents(eventsFromSwarm(rows))!;
  assert.equal(f.width, 5);
  const a = f.agents[4];
  assert.equal(a.steps, 3);
  assert.equal(a.state, 'save');
  assert.equal(a.verified, 1);
  assert.equal(a.cur!.steps[1].host, 'devpost.com');
  assert.equal(a.cur!.steps[0].query, 'Ada Chen devpost');
  assert.equal(f.totals.tokensIn, 900);
  assert.equal(f.agents[1].state, 'recalled');
  assert.equal(f.agents[1].cur!.steps[0].ms, null);
  assert.equal(f.agents[1].cur!.steps[0].tool, 'read');
  assert.equal(shortGoal(a.cur!.goal), 'Profile · Ada Chen');
  assert.equal(shortGoal(f.agents[1].cur!.goal), 'Roles · Hack X');
});

test('fleet: core stream lines are a fallback', () => {
  const at = new Date(1_800_000_000_000).toISOString();
  const evs = [
    { seq: 1, at, agent: 'agent_company', status: 'running', message: 'Lane 7: search_web Bo Li linkedin', url: null },
    { seq: 2, at, agent: 'agent_company', status: 'running', message: 'Lane 7: fetch_page https://x.com/bo (no) · blocked', url: 'https://x.com/bo' },
    { seq: 3, at, agent: 'agent_company', status: 'running', message: 'Lane 7: save_finding role · Saved: role Bo Li at Acme', url: null },
    { seq: 4, at, agent: 'agent_company', status: 'done', message: 'Company agent (lane 7): 3 tool calls, 1 pages, 1 findings saved', url: null },
    { seq: 5, at, agent: 'devpost', status: 'running', message: 'Reading', url: null },
  ];
  const f = fleetFromEvents(eventsFromLaneLines(evs))!;
  assert.equal(f.width, 7);
  assert.equal(f.agents[6].steps, 3);
  assert.equal(f.agents[6].state, 'done');
  assert.equal(f.agents[6].verified, 1);
  assert.equal(f.agents[6].cur!.steps[1].url, 'https://x.com/bo');
});

test("fleet: core's agent events with their fields in data (phase, ok, fromSlot, finding)", () => {
  const evs = [
    { seq: 1, at: at(0), agent: 'agent_profile', status: 'running', message: 'Lane 2: search_web Ada', url: null, data: { phase: 'start', callId: 'c1', slot: 2, role: 'profile', tool: 'search_web', query: 'Ada' } },
    { seq: 2, at: at(1), agent: 'agent_profile', status: 'running', message: 'Lane 2: search_web Ada', url: null, data: { phase: 'end', callId: 'c1', slot: 2, tool: 'search_web', ms: 700, ok: true, tokens: { in: 90, out: 10 } } },
    { seq: 3, at: at(2), agent: 'agent_profile', status: 'running', message: 'Lane 2: save_finding', url: null, data: { phase: 'end', callId: 'c2', slot: 2, tool: 'save_finding', ok: true, finding: { claim: 'Ada judged X', quote: 'Judges: Ada', source: 'https://x.dev', verified: true, newPerson: false } } },
    { seq: 4, at: at(3), agent: 'agent_ties', status: 'running', message: 'Lane 9: fetch_page', url: null, data: { phase: 'start', callId: 'c3', slot: 9, tool: 'fetch_page', url: 'https://x.dev', fromSlot: 2 } },
  ];
  const f = fleetFromEvents(evs)!;
  assert.ok(f);
  const two = f.agents.find((a) => a.slot === 2)!;
  assert.equal(two.verified, 1);
  assert.equal(two.last?.finding?.quote, 'Judges: Ada');
  assert.equal(f.agents.find((a) => a.slot === 9)!.state, 'fetch');
  assert.equal(f.handoffs.length, 1);
  assert.equal(f.handoffs[0].from, 2);
});
