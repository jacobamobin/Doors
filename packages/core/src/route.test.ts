import { describe, expect, test } from 'vitest';
import { routeOf } from './route';

describe('routing of the demo questions', () => {
  test.each([
    ['Who should I team with at HackAI Toronto @ StanHQ?', 'team_up'],
    ['Who should I team with at SOON Hackathon Fall 2026?', 'team_up'],
    ['Who can I team up with at Hack the Valley X?', 'team_up'],
    ['Who can get me into Hack the Valley X?', 'door'],
    ['Who have I built the most with?', 'built_most'],
    ['How do I get introduced to David Vu?', 'intro'],
    ['Who can get me hired at Stan?', 'door'],
    ["What's coming up?", 'coming_up'],
    ['How do Ethan and Aathithya connect?', 'connect'],
    ['What hackathons are coming up?', 'city'],
    ["What's on in Toronto this week?", 'city'],
  ])('%s -> %s', (q, route) => { expect(routeOf(q)).toBe(route); });
});

import { listBlock } from './chat';
describe('list block', () => {
  test('caps at 8 with a more count and hides junk titles', () => {
    const items = [{ title: '[REDACTED] Hackathon' }, ...Array.from({ length: 11 }, (_, i) => ({ title: `Event ${i}`, subtitle: 'x' }))];
    const b = listBlock('t', items) as { items: unknown[]; more?: number };
    expect(b.items).toHaveLength(8);
    expect(b.more).toBe(3);
    expect(JSON.stringify(b)).not.toMatch(/REDACTED/);
  });
});

describe('job-at-a-company questions route to the door', () => {
  test.each([
    ['Get me a job at Shopify', 'door'],
    ['get me a job at RBC.', 'door'],
    ['Help me get an interview at Wealthsimple?', 'door'],
    ['Find me an internship at Cohere', 'door'],
  ])('%s', (q, r) => expect(routeOf(q)).toBe(r));
  test('JOB_RE captures the company', async () => {
    const { JOB_RE } = await import('./route');
    expect(JOB_RE.exec('Get me a job at Shopify?')?.[1]).toBe('Shopify');
  });
});
