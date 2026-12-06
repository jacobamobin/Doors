import { describe, expect, it } from 'vitest';
import { RunMeter } from './meter';

describe('RunMeter', () => {
  it('counts model calls, tool calls by kind, distinct pages, findings, and a trailing 10 s rate', () => {
    let t = 1_000_000;
    const m = new RunMeter(() => t);
    m.model(); m.tool('fetch_page', true, 'https://a.com'); m.tool('read_stored', true, 'https://a.com'); m.tool('read_stored', true, 'person:1');
    m.tool('search_web', true, 'q'); m.tool('fetch_page', false, 'https://b.com'); m.tool('save_finding'); m.tool('verify'); m.tool('nope');
    m.finding(true); m.finding(null);
    t += 5000;
    const s = m.snapshot();
    expect(s.modelCalls).toBe(1);
    expect(s.toolCalls).toEqual({ search: 1, fetch: 2, readStored: 2, listLinks: 0, save: 1, verify: 1, total: 7 });
    expect(s.steps).toBe(8);
    expect(s.pagesRead).toBe(1);
    expect([s.findings, s.verified]).toEqual([2, 1]);
    expect(s.callsPerSecond).toBe(0.8);
    t += 20_000;
    expect(m.snapshot().callsPerSecond).toBe(0);
  });
});
