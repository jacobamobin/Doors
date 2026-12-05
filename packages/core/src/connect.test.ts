import { describe, expect, test } from 'vitest';
import { describeConnection, findPersonLoose } from './connect';
import type { Graph, Person } from './types';

const p = (id: string, name: string, o: Partial<Person> = {}): Person => ({ id, name, photoUrl: null, headline: null, devpost: null, github: null, lumaId: null, x: null, instagram: null, email: null, site: null, publicRole: null, confidence: 0.9, hidden: false, ...o });
const e = (id: string, a: string, b: string, evidence: string) => ({ id, src: { kind: 'person' as const, id: a }, dst: { kind: 'person' as const, id: b }, kind: 'teammate' as const, evidence, sourceUrl: 'https://x/' + id, confidence: 0.9, confirmed: false });

describe('describeConnection', () => {
  const g: Graph = {
    meId: 'me', places: {}, events: {},
    people: Object.fromEntries([p('me', 'Jacob Mobin'), p('eth', 'Ethan Chan', { devpost: 'ethanchac' }), p('aat', 'Aathithya Ananth'), p('yaz', 'Yazan Vickneswaran')].map((x) => [x.id, x])),
    edges: [e('1', 'eth', 'yaz', 'Built "X" together'), e('2', 'yaz', 'aat', 'Built "Y" together')],
  };
  test('names the people on the route, with no stray digits', () => {
    const a = findPersonLoose(g, 'ethanchac')!, b = findPersonLoose(g, 'Aathithya')!;
    const c = describeConnection(g, a.id, b.id)!;
    expect(c.text).toBe('Ethan Chan and Aathithya Ananth connect through Yazan Vickneswaran. First link: Built "X" together.');
    expect(c.text).not.toMatch(/\b0\b/);
    expect(c.steps.map((s) => s.personId)).toEqual(['yaz', 'aat']);
  });
});

describe('Ethan and Aathithya (QA 9)', () => {
  const g: Graph = {
    meId: 'me', places: {}, events: {},
    people: Object.fromEntries([p('me', 'Jacob Mobin'), p('chac', 'Ethan Chac', { devpost: 'ethanchac' }), p('qiu', 'Ethan Qiu'), p('aat', 'Aathithya Ananth'), p('yaz', 'Yazan Vickneswaran')].map((x) => [x.id, x])),
    edges: [e('1', 'me', 'chac', 'Built "Pocket GPT" together'), e('2', 'me', 'aat', 'Built "Bin Buddy" together'), e('3', 'chac', 'yaz', 'Built "X" together'), e('4', 'yaz', 'aat', 'Built "Y" together')],
  };
  test('"Ethan" resolves to the teammate, and the route avoids the asker', () => {
    const a = findPersonLoose(g, 'Ethan')!;
    expect(a.id).toBe('chac');
    const c = describeConnection(g, a.id, findPersonLoose(g, 'Aathithya')!.id)!;
    expect(c.steps.map((s) => s.personId)).toEqual(['yaz', 'aat']);
    expect(c.text).toContain('Ethan Chac and Aathithya Ananth connect through Yazan Vickneswaran');
    expect(c.text).not.toMatch(/Qiu/);
  });
});

describe('the asker is the bridge', () => {
  const g: Graph = {
    meId: 'me', places: {}, events: {},
    people: Object.fromEntries([p('me', 'Jacob Mobin'), p('chac', 'Ethan Chac'), p('aat', 'Aathithya Ananth')].map((x) => [x.id, x])),
    edges: [e('1', 'me', 'chac', 'Built "Pocket GPT" together'), e('2', 'me', 'aat', 'Built "Bin Buddy" together')],
  };
  test('says "you", not the asker\'s name', () => {
    const c = describeConnection(g, 'chac', 'aat')!;
    expect(c.text).toBe('Ethan Chac and Aathithya Ananth both built with you: Pocket GPT with Ethan, Bin Buddy with Aathithya.');
  });
});

import { introBlocks } from './chat';
import { strongPathBetween } from './graph';
describe('intro card request shape', () => {
  const g: Graph = {
    meId: 'me', places: {}, events: {},
    people: Object.fromEntries([p('me', 'Jacob Mobin'), p('aat', 'Aathithya Ananth'), p('vu', 'David Vu')].map((x) => [x.id, x])),
    edges: [e('1', 'me', 'aat', 'Built "Bin Buddy" together'), e('2', 'aat', 'vu', 'Built "JustAStartUp" together')],
  };
  test('the intro block is about the target and its path starts with the bridge', () => {
    const r = strongPathBetween(g, 'me', 'vu')!;
    const blocks = introBlocks(g, g.people.vu, r.steps, r.strength);
    const intro = blocks.find((b) => b.type === 'intro') as { personId: string; path: { personId: string }[] };
    expect(intro.personId).toBe('vu');
    expect(intro.path[0].personId).toBe('aat');
    // IntroCard: bridge = path[0], button asks the bridge (toId) about the card's person (aboutId); they must differ.
    expect(intro.path[0].personId).not.toBe(intro.personId);
  });
});
