import { describe, expect, test } from 'vitest';
import { dedupeFacts, sameFact } from './facts';
import { swarmOf } from './swarm';

describe('evidence facts', () => {
  test('lines that differ only by their label are one fact', () => {
    expect(sameFact('Judge: Canada Leader, Employee Engagement & Early Talent @ IBM', 'Headline: Canada Leader, Employee Engagement & Early Talent @ IBM')).toBe(true);
    expect(sameFact('Judge: Canada Leader, Employee Engagement…', 'Headline: Canada Leader, Employee Engagement & Early Talent @ IBM')).toBe(true);
    expect(sameFact('Works at IBM', 'Built "Bin Buddy" together')).toBe(false);
    expect(dedupeFacts([{ text: 'Judge: Recruiter @ IBM' }, { text: 'Headline: Recruiter @ IBM' }, { text: 'Built "X" together' }]).map((e) => e.text)).toEqual(['Judge: Recruiter @ IBM', 'Built "X" together']);
  });
});

describe('swarm readiness', () => {
  test('a fresh session whose only job (the name lookup) is done is not settled until the session says so', () => {
    const row = { id: 'r', kind: 'resolve_candidates', status: 'done', depth: 0, dedupe_key: 'resolve_candidates:x', payload: { name: 'X' }, locked_at: null, finished_at: '2026-12-05T10:00:00Z', created_at: '2026-12-05T10:00:00Z', session_at: '2026-12-05T10:00:00Z', url: null, people: null, events: null, next: null };
    expect(swarmOf([row], { ready: false, settled: false })).toMatchObject({ ready: false, settled: false });
    expect(swarmOf([row], { ready: true, settled: true }).settled).toBe(true);
    expect(swarmOf([{ ...row, status: 'running' }], { ready: true, settled: true }).settled).toBe(false);
  });
});
