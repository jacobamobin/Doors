
import { withStoredPages, plannedRun } from './swarm';
import { describe, expect, it } from 'vitest';
describe('stored pages at pick', () => {
  const base = { agents: [{ id: 'j1', kind: 'devpost profile', label: 'Reading Devpost: x', source: 'devpost.com', status: 'done' as const, startedAt: null, finishedAt: null, ms: 1200, found: { people: 1, events: 0, projects: 0, links: 0 }, depth: 0, url: 'https://devpost.com/x' }],
    totals: { agents: 1, running: 0, queued: 0, done: 1, cached: 0, failed: 0, people: 1, events: 0, projects: 0, sources: 1, pages: 1 }, ready: false, settled: false };
  it('adds only real stored pages, recalled, with no duration, skipping urls a job already read', () => {
    const s = withStoredPages(base, [{ url: 'https://devpost.com/x', title: 'X', host: 'devpost.com', fetched_at: '2026-11-01T00:00:00Z' }, { url: 'https://luma.com/hackai', title: 'HackAI', host: 'luma.com', fetched_at: '2026-11-02T00:00:00Z' }]);
    expect(s.agents.map((a) => a.id)).toEqual(['j1', 'stored:https://luma.com/hackai']);
    expect(s.agents[1]).toMatchObject({ status: 'cached', recalled: true, stored: true, ms: null, startedAt: null, finishedAt: '2026-11-02T00:00:00.000Z', label: 'Recalled: HackAI' });
    expect(s.totals).toMatchObject({ agents: 1, stored: 1 });
  });
  it('a planned run carries the configured size and no measured numbers', () => {
    const r = plannedRun();
    expect(r.planned).toBe(true);
    expect(r.maxWidth).toBeGreaterThan(0);
    expect([r.width, r.inUse, r.peak, r.active]).toEqual([null, null, null, false]);
  });
});
