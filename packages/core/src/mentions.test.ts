import { describe, expect, it } from 'vitest';
import { mentionsOf } from './mentions';

describe('chat mentions', () => {
  const people = { a: { name: 'Ricky Patel' }, b: { name: 'Jay Chopra' }, c: { name: 'Jay Chopra' }, d: { name: 'Omid Latifi' } };
  it('links every named person by id, and first names of referenced people', () => {
    const ans = { blocks: [{ type: 'text', text: 'You talked with Ricky Patel and Jay Chopra. Ricky was at HackAI.' }, { type: 'people', title: 'x', people: [{ personId: 'c', name: 'Jay Chopra', reason: 'Built Foo' }] }], followUps: ['Draft a message to Jay'] };
    const m = mentionsOf(ans, people);
    expect(m.people).toEqual({ 'Ricky Patel': 'a', 'Jay Chopra': 'c', Jay: 'c' });
  });
  it('never links an ambiguous name the answer does not reference', () => {
    const m = mentionsOf({ blocks: [{ type: 'text', text: 'Jay Chopra and Omid Torabi were there.' }], followUps: [] }, people);
    expect(m.people).toEqual({});
  });
  it('a pass person shown with an id in the answer is linked even when not in the graph', () => {
    const m = mentionsOf({ blocks: [{ type: 'passes', passes: [{ personId: 'x', name: 'Omid Torabi' }] }, { type: 'text', text: 'You hung out with Omid Torabi.' }], followUps: [] }, people);
    expect(m.mentions).toEqual([{ name: 'Omid Torabi', id: 'x', kind: 'person' }]);
  });
});
