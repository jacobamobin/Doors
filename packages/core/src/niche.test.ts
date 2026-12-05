import { describe, expect, it } from 'vitest';
import { GTA_CITY_RE, NICHES, nicheFor, nicheJsRegex, nicheLead, nicheQuestion, scoreNiche, type NicheResult } from './niche';
import { routeOf } from './route';
import { draftMessage, type DraftArgs } from './draft';
import type { Person } from './types';

describe('niche question detection', () => {
  it.each([
    ['Who in Toronto builds robotics projects?', 'robotics'],
    ['Who should I meet who is into computer vision?', 'computer-vision'],
    ['Who is building AI agents in Toronto that I could reach?', 'ai-agents'],
    ['fintech people in Toronto', 'fintech'],
    ['find me game dev people', 'game-dev'],
    ['climate people in Toronto', 'climate'],
    ['Who works on AR/VR?', 'ar-vr'],
  ])('%s -> %s', (q, key) => expect(nicheQuestion(q)?.key).toBe(key));
  it('falls back to a plain token match for an unknown topic', () => {
    const n = nicheQuestion('Who builds quantum computing tools?');
    expect(n?.label).toBe('quantum computing tools');
    expect(nicheFor('bioinformatics')?.terms).toEqual(['bioinformatics']);
  });
  it('leaves the demo questions alone', () => {
    for (const q of ['Who have I built the most with?', 'Who should I team with at HackAI Toronto @ StanHQ?', 'Who can get me into Hack the Valley X?', 'How do I get introduced to David Vu?', 'Who can get me hired at Stan?', 'How do Ethan and Aathithya connect?', "What's coming up?", 'What hackathons are coming up?']) expect(nicheQuestion(q)).toBeNull();
  });
});

describe('GTA venue rule', () => {
  const re = new RegExp(GTA_CITY_RE.replace(/\\m/g, '\\b').replace(/\\M/g, '\\b'), 'i');
  it.each([['55 St George St, Toronto, ON M5S 0C9, Canada', true], ['4180 Duke of York Blvd, Mississauga, ON L5B 3W3', true], ['1280 Main St W, Hamilton, ON L8S 4L8', false], ['69 Union St, Kingston, ON K7L 2N9', false], ['Lamoureux, 100 Louis-Pasteur Private, Ottawa, ON K1N 9B2', false], ['United States', false], ['', false]])('%s -> %s', (a, ok) => expect(re.test(a)).toBe(ok));
});

describe('niche matcher', () => {
  const robotics = NICHES.find((n) => n.key === 'robotics')!;
  const ai = NICHES.find((n) => n.key === 'ai-agents')!;
  it('matches synonyms and whole-word short terms only', () => {
    const re = nicheJsRegex(robotics);
    expect(re.test('A ROS node for a drone')).toBe(true);
    expect(re.test('Arduino plant waterer')).toBe(true);
    expect(re.test('A rostering app')).toBe(false);
    expect(re.test('Recipe finder')).toBe(false);
  });
  it('does not treat every "agent" or "game" word as the niche', () => {
    expect(nicheJsRegex(ai).test('Real estate agent matcher')).toBe(false);
    expect(nicheJsRegex(ai).test('A LangChain agentic planner')).toBe(true);
  });
});

describe('niche ranking', () => {
  const base = { personId: 'p', projects: 1, wins: 0, headlineHit: false, gta: false, latestYear: 2026, evidence: [], stated: null };
  it('more projects, wins, a stated title and GTA evidence each raise the score', () => {
    const s = (o: Partial<typeof base>) => scoreNiche({ ...base, ...o }, 2026);
    expect(s({ projects: 3 })).toBeGreaterThan(s({ projects: 1 }));
    expect(s({ wins: 1 })).toBeGreaterThan(s({}));
    expect(s({ headlineHit: true })).toBeGreaterThan(s({}));
    expect(s({ gta: true })).toBeGreaterThan(s({}));
    expect(s({ latestYear: 2026 })).toBeGreaterThan(s({ latestYear: 2022 }));
  });
});

describe('niche answer lead', () => {
  const r = (c: Partial<NicheResult['counts']>): NicheResult => ({ niche: NICHES[0], door: { target: { kind: 'niche', id: 'robotics' }, known: [], oneHop: [], outside: [], researching: false }, projects: [], events: [], counts: { people: 41, gta: 41, sinceYear: 2023, oneHop: 3, known: 0, ...c } });
  it('states real numbers', () => expect(nicheLead(r({}))).toBe('41 people have built robotics projects at GTA hackathons since 2023; 0 you know, 3 are one hop from you.'));
  it('says so when nobody is stored', () => expect(nicheLead(r({ people: 0, gta: 0 }))).toMatch(/no one/));
  it('does not claim GTA hackathons when only titles match', () => expect(nicheLead(r({ people: 4, gta: 0 }))).toMatch(/No robotics projects at GTA hackathons/));
});

describe('niche drafts by tier', () => {
  const P = (id: string, name: string) => ({ id, name, confidence: 1 } as Person);
  const me = P('m', 'Jacob Mobin'), to = P('a', 'Aathithya Ananth');
  const E = { projects: [], events: [] };
  const bad = async () => JSON.stringify({ body: 'Hey Isabella, we were great friends.', blurb: 'They want to chat.' });
  const job = (over: Partial<DraftArgs>): DraftArgs => ({ me, to, about: null, target: { kind: 'niche', id: 'robotics' }, targetName: 'robotics', evidence: [], channel: 'gmail', facts: { meTo: E, toAbout: E, meAbout: E }, ...over });
  it('known: asks what they build, naming the topic and the real project', async () => {
    const d = await draftMessage(job({ company: { tier: 'teammate' }, facts: { meTo: { projects: ['Bin Buddy'], events: [] }, toAbout: E, meAbout: E } }), bad);
    expect(d.body).toContain('Hi Aathithya'); expect(d.body).toMatch(/getting into robotics/); expect(d.body).toContain('Bin Buddy');
  });
  it('outside: cold note with one public fact and no claimed relationship', async () => {
    const d = await draftMessage(job({ company: { tier: 'outside', fact: 'I saw that you built Arbiter at Aethera Hacks, 2026' } }), bad);
    expect(d.body).toContain('Arbiter at Aethera Hacks'); expect(d.body).not.toMatch(/\bwe\b|\bour\b|you and I/i);
  });
  it('one hop: asks the bridge for an intro and names the topic', async () => {
    const about = P('i', 'Isabella Zhong');
    const d = await draftMessage(job({ about, company: { tier: 'oneHop' }, facts: { meTo: { projects: ['Bin Buddy'], events: [] }, toAbout: { projects: ['JustAStartUp'], events: [] }, meAbout: E } }), bad);
    expect(d.body).toContain('Isabella Zhong'); expect(d.body).toContain('robotics'); expect(d.body).toContain('JustAStartUp');
  });
  it('routes niche questions to the model route only when no fast path takes them (not a door)', () => expect(routeOf('Who builds robotics projects?')).not.toBe('door'));
});
