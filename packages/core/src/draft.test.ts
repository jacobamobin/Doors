import { describe, expect, it } from 'vitest';
import { draftMessage, roleProblem, roleWhy, type DraftArgs } from './draft';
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

describe('draft: job at a company, by tie strength', () => {
  const bad = async () => JSON.stringify({ body: 'Hey Isabella, we were great friends, I love your work.', blurb: 'They want a job.' });
  const E = { projects: [], events: [] };
  const job = (over: Partial<DraftArgs>): DraftArgs => ({ me, to, about: null, target: { kind: 'company', id: 'c' }, targetName: 'Shopify', evidence: [], channel: 'gmail', facts: { meTo: E, toAbout: E, meAbout: E }, ...over });

  it('teammate: asks for a referral and cites the real project', async () => {
    const a = job({ company: { tier: 'teammate' }, facts: { meTo: { projects: ['Bin Buddy'], events: [] }, toAbout: E, meAbout: E } });
    const d = await draftMessage(a, bad);
    expect(d.body).toContain('Hi Aathithya');
    expect(d.body).toMatch(/refer me at Shopify/);
    expect(d.body).toContain('Bin Buddy');
    expect(d.subject).toMatch(/Shopify/);
  });
  it('acquaintance: lighter ask, only the shared event, no referral and no project claim', async () => {
    const a = job({ company: { tier: 'acquaintance' }, facts: { meTo: { projects: [], events: ['SolutionHacks'] }, toAbout: E, meAbout: E } });
    const d = await draftMessage(a, bad);
    expect(d.body).toMatch(/how the team hires, or who I should talk to/);
    expect(d.body).toContain('SolutionHacks');
    expect(d.body).not.toMatch(/refer me|built/);
  });
  it('one hop: asks the bridge for an intro to the person at the company, naming how the bridge knows them', async () => {
    const a = job({ about, company: { tier: 'oneHop' }, facts: { meTo: { projects: ['Bin Buddy'], events: [] }, toAbout: { projects: ['JustAStartUp'], events: [] }, meAbout: E } });
    const d = await draftMessage(a, bad);
    expect(d.body).toContain('Hi Aathithya');
    expect(d.body).toContain('Isabella Zhong');
    expect(d.body).toContain('Shopify');
    expect(d.body).toContain('JustAStartUp');
    expect(d.blurb).toContain('Shopify');
  });
  it('outside: a cold note with one public fact and no claimed relationship', async () => {
    const a = job({ company: { tier: 'outside', fact: 'I saw on your public profile that you are a Software Engineer at Shopify' } });
    const d = await draftMessage(a, bad);
    expect(d.body).toContain('Hi Aathithya');
    expect(d.body).toContain('Software Engineer at Shopify');
    expect(d.body).not.toMatch(/\bwe\b|\bour\b|you and I/i);
    expect(roleProblem(a, 'Hi Aathithya,\n\nWe built Bin Buddy together. I am interested in roles at Shopify.\n\nJacob', 'Jacob Mobin is interested in roles at Shopify.')).toBe('cold note claims a relationship');
  });
});

describe('draft: acquaintance company wording is pinned', () => {
  const P = (id: string, name: string) => ({ id, name, confidence: 1 } as Person);
  const me = P('m', 'Jacob Mobin'), ricky = P('r', 'Ricky Chen');
  const mk = (hereNow: string | null): DraftArgs => ({ me, to: ricky, about: null, target: { kind: 'company', id: 'c' }, targetName: 'Stan', evidence: ['Hosted HackAI Toronto @ StanHQ'], channel: 'gmail', company: { tier: 'acquaintance' },
    facts: { meTo: { projects: [], events: ['HackAI Toronto @ StanHQ'] }, toAbout: { projects: [], events: [] }, meAbout: { projects: [], events: [] }, me: { projects: [], eventCount: 3, hereNow } } });
  const never = async () => { throw new Error('model must not be called'); };
  it('present tense when the shared event is on now, with no filler chain', async () => {
    const d = await draftMessage(mk('HackAI Toronto @ StanHQ'), never);
    expect(d.body).toBe("Hi Ricky,\n\nIt's Jacob. I'm at HackAI Toronto @ StanHQ right now. I'm interested in working at Stan. Could you tell me how the team hires, or who I should talk to?\n\nThanks,\nJacob");
    expect(d.body).not.toMatch(/came across|figured|I saw that you/);
    expect(d.subject).toBe('Working at Stan?');
  });
  it('past tense when the event is over', async () => {
    const d = await draftMessage(mk(null), never);
    expect(d.body).toContain('We were both at HackAI Toronto @ StanHQ.');
    expect(d.body).not.toMatch(/right now/);
  });
  it('chat channel stays short', async () => {
    const d = await draftMessage({ ...mk('HackAI Toronto @ StanHQ'), channel: 'imessage' }, never);
    expect(d.body.length).toBeLessThanOrEqual(160); expect(d.body).toMatch(/^Hey Ricky, it's Jacob\./);
  });
});

describe('fast drafts', () => {
  const never = async () => { throw new Error('model must not be called'); };
  const david = P('d', 'David Vu');
  const intro = (channel: DraftArgs['channel']): DraftArgs => ({ me, to, about: david, target: { kind: 'person', id: 'd' }, targetName: 'David Vu', evidence: [], channel,
    facts: { meTo: { projects: ['Bin Buddy'], events: [] }, toAbout: { projects: ['JustAStartUp'], events: [] }, meAbout: { projects: [], events: [] } } });
  it('chat channels are built in code from the facts, without the model', async () => {
    for (const ch of ['imessage', 'instagram', 'x'] as const) {
      const d = await draftMessage(intro(ch), never);
      expect(d.source).toBe('code');
      expect(d.body).toContain('David Vu');
      expect(d.body.length).toBeLessThanOrEqual(ch === 'x' ? 140 : ch === 'imessage' ? 160 : 200);
      // X has room for the ask and how the bridge knows the target only
      if (ch !== 'x') expect(roleProblem(intro(ch), d.body, d.blurb)).toBeNull();
    }
    expect((await draftMessage(intro('imessage'), never)).body).toBe("Hey Aathithya, it's Jacob. Could you introduce me to David Vu? You and David built JustAStartUp together. You and I built Bin Buddy together.");
  });
  it('email: the model polishes the middle, streamed as partials, and the frame is code', async () => {
    const parts: string[] = [];
    const words = 'Could you introduce me to David Vu? You and David built JustAStartUp together, which is why I am asking. You and I also built Bin Buddy together.'.split(' ');
    const streamed = async (_s: string, _u: string, onDelta?: (t: string) => void) => { for (const w of words) onDelta?.(w + ' '); return words.join(' '); };
    const d = await draftMessage(intro('gmail'), streamed, (p) => parts.push(p.body));
    expect(d.source).toBe('model');
    expect(d.subject).toBe('Intro to David Vu?');
    expect(d.body.startsWith('Hi Aathithya,\n\nCould you introduce me to David Vu?')).toBe(true);
    expect(d.body).toMatch(/I put a two-line blurb below you can forward\.\n\nThanks,\nJacob$/);
    expect(parts[0]).toMatch(/^Hi Aathithya,/);
    expect(parts.length).toBeGreaterThan(5);
    for (let i = 1; i < parts.length; i++) expect(parts[i].length).toBeGreaterThanOrEqual(parts[i - 1].length);
  });
  it('email: a model that breaks a rule or fails gives the plain code wording, which passes the guards', async () => {
    const pronoun = async () => 'Could you introduce me to David Vu? You built JustAStartUp with him. You and I built Bin Buddy together.';
    for (const m of [pronoun, never]) {
      const d = await draftMessage(intro('gmail'), m);
      expect(d.source).toBe('template');
      expect(d.body).toContain('Could you introduce me to David Vu? You and David built JustAStartUp together');
      expect(roleProblem(intro('gmail'), d.body, d.blurb)).toBeNull();
    }
  });
});

describe('role evidence in words', () => {
  it('turns a role_at line into a sentence, never the raw evidence', () => {
    expect(roleWhy('Judge at Hack the Valley X: Senior Consultant / CGI')).toBe("I saw you're judging Hack the Valley X as a Senior Consultant at CGI.");
    expect(roleWhy('Mentor at HackAI: Founder @ Acme, prev Google', true)).toBe("I saw you're mentoring at HackAI.");
    expect(roleWhy('Built "X" together')).toBeNull();
  });
});

describe('blurb: describes the sender, strongest evidence first', () => {
  const never = async () => { throw new Error('model must not be called'); };
  const sender = { projects: [{ title: 'Pocket GPT', partner: 'Ethan' }, { title: 'Bin Buddy', partner: 'Aathithya' }], eventCount: 11, hereNow: null };
  const known: DraftArgs = { me, to, about: null, target: { kind: 'event', id: 'h' }, targetName: 'Hack the Valley X', evidence: [], channel: 'imessage',
    facts: { meTo: { projects: ['Bin Buddy'], events: ['SolutionHacks', 'GenAI Genesis 2025'] }, toAbout: { projects: [], events: [] }, meAbout: { projects: [], events: [] }, me: sender } };
  it('known tier at a hackathon door: the shared project, not co-attendance, and never "reaching out"', async () => {
    for (const ch of ['imessage', 'gmail'] as const) {
      const d = await draftMessage({ ...known, channel: ch }, never);
      expect(d.blurb).toBe('Jacob Mobin has built Bin Buddy with Aathithya and has been at 11 hackathons and events. Jacob wants to hear how taking part in Hack the Valley X works.');
    }
  });
  it('no tier says the sender is reaching out to the recipient', async () => {
    const E = { projects: [], events: [] };
    const cases: DraftArgs[] = [
      known,
      { ...known, facts: { ...known.facts!, meTo: { projects: [], events: ['SolutionHacks'] } } },
      { ...known, to: P('p', 'Peter Morgan'), facts: { meTo: E, toAbout: E, meAbout: E, me: sender } },
      { ...known, target: { kind: 'person', id: 'a' }, targetName: 'Aathithya Ananth' },
      { ...known, target: { kind: 'company', id: 'c' }, targetName: 'IBM', company: { tier: 'outside', fact: 'I saw that your public headline reads "Recruiter @ IBM"' }, facts: { meTo: E, toAbout: E, meAbout: E, me: sender } },
      { ...known, about: P('d', 'David Vu'), target: { kind: 'person', id: 'd' }, targetName: 'David Vu', facts: { ...known.facts!, toAbout: { projects: ['JustAStartUp'], events: [] } } },
    ];
    for (const a of cases) for (const ch of ['imessage', 'gmail'] as const) {
      const d = await draftMessage({ ...a, channel: ch }, never);
      expect(d.blurb).not.toMatch(/reaching out/i);
      expect(d.blurb).toMatch(/^Jacob/);
    }
  });
});
