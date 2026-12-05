import { beforeEach, describe, expect, test } from 'vitest';
import { MemoryJobStore, complete, enqueue, fail, runOne, type JobSpec } from './queue';

const spec: JobSpec = { kind: 'devpost_hackathon', key: 'hackai-toronto', payload: { subdomain: 'hackai-toronto' } };
const other: JobSpec = { kind: 'devpost_profile', key: 'someone', payload: { username: 'someone' } };
let s: MemoryJobStore;
beforeEach(() => { s = new MemoryJobStore(); });

async function sharedPage() {
  await enqueue(s, 'A', spec, 0);
  await enqueue(s, 'B', spec, 0);
  await complete(s, s.jobs[0].id, { nodes: [{ kind: 'event', id: 'e1' }], next: [] });
}

describe('queue', () => {
  test('same page for two sessions is one job', async () => {
    expect(await enqueue(s, 'A', spec, 0)).toBe('queued');
    expect(await enqueue(s, 'B', spec, 0)).toBe('attached');
    expect(s.jobs.length).toBe(1);
  });
  test('both sessions get the result', async () => {
    await sharedPage();
    expect(s.itemsFor('A')).toEqual(s.itemsFor('B'));
    expect(s.itemsFor('A')).toHaveLength(1);
    expect(s.eventsFor('A').at(-1)).toMatchObject({ status: 'done' });
    expect(s.eventsFor('B').at(-1)).toMatchObject({ status: 'done' });
  });
  test('a later session reuses a finished job and gets its nodes', async () => {
    await sharedPage();
    expect(await enqueue(s, 'C', spec, 0)).toBe('reused');
    expect(s.itemsFor('C')).toEqual(s.itemsFor('A'));
  });
  test('reuse enqueues the next jobs at depth + 1', async () => {
    await enqueue(s, 'A', spec, 0);
    await complete(s, s.jobs[0].id, { nodes: [], next: [other] });
    expect(await enqueue(s, 'C', spec, 1)).toBe('reused');
    expect(s.jobs.map((j) => j.kind)).toEqual(['devpost_hackathon', 'devpost_profile']);
    expect(s.links.find((l) => l.sessionId === 'C' && l.jobId === s.jobs[1].id)!.depth).toBe(2);
  });
  test('a finished job older than 7 days runs again', async () => {
    await sharedPage();
    const later = Date.now() + 8 * 24 * 3600 * 1000;
    expect(await enqueue(s, 'C', spec, 0, later)).toBe('queued');
    expect(s.jobs[0].status).toBe('pending');
  });
  test('complete enqueues next at depth + 1 for each session', async () => {
    await enqueue(s, 'A', spec, 0);
    await enqueue(s, 'B', spec, 1);
    await complete(s, s.jobs[0].id, { nodes: [], next: [other] });
    const depths = s.links.filter((l) => l.jobId === s.jobs[1].id).map((l) => [l.sessionId, l.depth]);
    expect(depths).toEqual([['A', 1], ['B', 2]]);
  });
  test('depth 4 is capped', async () => expect(await enqueue(s, 'A', other, 4)).toBe('capped'));
  test('201st job is capped', async () => {
    for (let i = 0; i < 200; i++)
      expect(await enqueue(s, 'A', { kind: 'web_page', key: `p${i}`, payload: {} }, 0)).toBe('queued');
    expect(await enqueue(s, 'A', { kind: 'web_page', key: 'p200', payload: {} }, 0)).toBe('capped');
    expect(s.jobs.length).toBe(200);
  });
  test('third failure is dead and the session carries on', async () => {
    await enqueue(s, 'A', spec, 0);
    const id = s.jobs[0].id;
    expect(await fail(s, id, 'HTTP 429')).toBe('retry');
    expect(await fail(s, id, 'HTTP 429')).toBe('retry');
    expect(await fail(s, id, 'HTTP 429')).toBe('dead');
    expect(s.eventsFor('A').at(-1)).toMatchObject({ status: 'failed' });
    expect(s.itemsFor('A')).toEqual([]);
    expect(await enqueue(s, 'A', other, 0)).toBe('queued');
  });
  test('a dead job is not retried by a new session within the hour, but is later', async () => {
    await enqueue(s, 'A', spec, 0);
    for (let i = 0; i < 3; i++) await fail(s, s.jobs[0].id, 'x');
    expect(await enqueue(s, 'B', spec, 0)).toBe('reused');
    expect(await enqueue(s, 'B', spec, 0, Date.now() + 2 * 3600 * 1000)).toBe('queued');
  });
  test('runOne: a failing handler is retried then dead, a good one completes', async () => {
    await enqueue(s, 'A', spec, 0);
    await enqueue(s, 'A', other, 0);
    const handlers = {
      devpost_hackathon: async () => { throw new Error('HTTP 500'); },
      devpost_profile: async () => ({ nodes: [{ kind: 'person' as const, id: 'p1' }], next: [] }),
    };
    while (await runOne(s, handlers)) { /* drain */ }
    expect(s.jobs.map((j) => j.status)).toEqual(['dead', 'done']);
    expect(s.itemsFor('A')).toEqual([{ kind: 'person', id: 'p1' }]);
  });
  test('runOne: unknown kinds fail rather than hang', async () => {
    await enqueue(s, 'A', spec, 0);
    while (await runOne(s, {})) { /* drain */ }
    expect(s.jobs[0].status).toBe('dead');
  });
  test('handler emit reaches every attached session', async () => {
    await enqueue(s, 'A', spec, 0);
    await enqueue(s, 'B', spec, 0);
    await runOne(s, { devpost_hackathon: async (_p, ctx) => { await ctx.emit('devpost', 'Reading page', 'https://x.test'); return { nodes: [], next: [] }; } });
    expect(s.eventsFor('B')[0]).toMatchObject({ status: 'running', url: 'https://x.test' });
  });
  test('every agent that says it is running also ends, under the same name (S7: the name lookup)', async () => {
    const rs = { kind: 'resolve_candidates' as const, key: 'zqxv', payload: { name: 'Zqxv' } };
    await enqueue(s, 'A', rs, 0);
    await runOne(s, { resolve_candidates: async (_p, ctx) => { await ctx.emit('resolve', 'Searching the web for "Zqxv"'); return { nodes: [], next: [], summary: 'Found 0 possible matches for Zqxv' }; } });
    const ev = s.eventsFor('A');
    expect(ev.map((e) => [e.agent, e.status])).toEqual([['resolve_candidates', 'running'], ['resolve_candidates', 'done']]);
    // a job with an empty summary still ends
    await enqueue(s, 'A', { ...rs, key: 'quiet' }, 0);
    await runOne(s, { resolve_candidates: async (_p, ctx) => { await ctx.emit('resolve', 'Searching'); return { nodes: [], next: [], summary: '' }; } });
    expect(s.eventsFor('A').slice(2).map((e) => e.status)).toEqual(['running', 'done']);
  });
});
