import { describe, expect, it } from 'vitest';
import { draftMessage, roleProblem, type DraftArgs } from './draft';
import type { Person } from './types';

const P = (id: string, name: string): Person => ({ id, name, confidence: 1 } as Person);
const me = P('m', 'Jacob Mobin'), to = P('a', 'Aathithya Ananth'), about = P('i', 'Isabella Zhong');
const args: DraftArgs = {
  me, to, about, target: { kind: 'event', id: 'e' }, targetName: 'Hack the Valley X', evidence: [], channel: 'instagram',
  facts: { meTo: { projects: ['Bin Buddy'], events: ['SolutionHacks'] }, toAbout: { projects: ['JustAStartUp'], events: [] }, meAbout: { projects: [], events: [] } },
};

describe('draft roles', () => {
  it('rejects a greeting to the target and a blurb that pairs the wrong person with a project', () => {
    expect(roleProblem(args, 'Hey Isabella, it\'s Jacob. Could you introduce me to someone there?', 'x')).toMatch(/greeting/);
    const body = 'Hey Aathithya, it\'s Jacob. Could you introduce me to Isabella Zhong at Hack the Valley X? You two built JustAStartUp. You and I built Bin Buddy.';
    expect(roleProblem(args, body, 'Jacob Mobin built Bin Buddy with Isabella Zhong and wants to hear about Hack the Valley X.')).toMatch(/wrong person/);
    expect(roleProblem(args, body, 'Jacob Mobin wants to meet Isabella Zhong at Hack the Valley X.')).toBeNull();
  });
  it('falls back to the template when the model mixes up roles', async () => {
    const bad = async () => JSON.stringify({ body: 'Hey Isabella, it\'s Jacob, I need an intro to someone there.', blurb: 'Jacob built Bin Buddy with the recipient.' });
    const d = await draftMessage(args, bad);
    expect(d.body).toContain('Hey Aathithya');
    expect(d.body).toContain('Isabella Zhong');
    expect(d.body).toContain('Hack the Valley X');
    expect(d.body).toContain('JustAStartUp');
    expect(d.blurb).not.toMatch(/Bin Buddy|recipient/);
  });
  it('rejects gendered pronouns and invented claims about people', () => {
    const body = "Hey Aathithya, it's Jacob. Could you introduce me to Isabella Zhong at Hack the Valley X? You built JustAStartUp with her. You and I built Bin Buddy.";
    const blurb = 'Jacob Mobin built Bin Buddy and wants to hear about Hack the Valley X.';
    expect(roleProblem(args, body, blurb)).toBe('gendered pronoun');
    expect(roleProblem(args, body.replace('with her', 'with Isabella'), blurb)).toBeNull();
    expect(roleProblem(args, body.replace('with her', 'with Isabella') + ' You know hackathons well.', blurb)).toBe('claim not in the facts');
  });
  it('person door: recipient is the via person, target is the person, no door, never garbled', async () => {
    const david = P('d', 'David Vu');
    const a: DraftArgs = { me, to, about: david, target: { kind: 'person', id: 'd' }, targetName: 'David Vu', evidence: [], channel: 'gmail',
      facts: { meTo: { projects: ['Bin Buddy'], events: [] }, toAbout: { projects: [], events: ['SolutionHacks', 'HackAI'] }, meAbout: { projects: [], events: [] } } };
    const garbled = async () => JSON.stringify({ subject: 'x', body: 'Hi David, want to catch up? note: role check failed', blurb: 'They want to meet.' });
    const d = await draftMessage(a, garbled);
    expect(d.body).toContain('Hi Aathithya');
    expect(d.body).toContain('David Vu');
    expect(d.body).not.toMatch(/role check|failed|catch up/);
    expect(d.blurb).toContain('wants to meet David');
    expect(d.subject).toBe('Intro to David Vu?');
  });
});

import { test } from 'vitest';
describe('draft facts', () => {
  test('a project the pair did not build together is rejected', () => {
    const a: DraftArgs = { me: P('m', 'Jacob Mobin'), to: P('a', 'Aathithya Ananth'), about: null, target: { kind: 'person', id: 'a' }, targetName: 'Aathithya Ananth', channel: 'gmail',
      evidence: ['Built "Ability" together', 'Built "JustAStartUp" together'], facts: { meTo: { projects: ['Bin Buddy'], events: [] }, toAbout: { projects: [], events: [] }, meAbout: { projects: [], events: [] } } };
    expect(roleProblem(a, 'Hi Aathithya,\n\nWant to catch up? We built Bin Buddy together, and also Ability and JustAStartUp.\n\nJacob', 'Jacob Mobin built Bin Buddy with Aathithya.')).toMatch(/not shared/);
    expect(roleProblem(a, 'Hi Aathithya,\n\nWant to catch up? We built Bin Buddy together.\n\nJacob', 'Jacob Mobin built Bin Buddy with Aathithya.')).toBeNull();
  });
});
