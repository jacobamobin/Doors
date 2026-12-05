import { describe, expect, test } from 'vitest';
import { checkGenBlock, composeAnswer, composeLayout, doorStats, passStats, placeBlocks, readLayout, sanitizeBlocks, type ComposeCall } from './genui';
import type { Answer, Block } from './blocks';
import type { Graph, Person } from './types';

const p = (id: string, name: string): Person => ({ id, name, photoUrl: null, headline: null, devpost: null, github: null, lumaId: null, x: null, instagram: null, email: null, site: null, publicRole: null, confidence: 0.9, hidden: false });
const g: Graph = { meId: 'me', places: {}, events: {}, edges: [], people: Object.fromEntries([p('me', 'Jacob Mobin'), p('a', 'Aathithya Ananth')].map((x) => [x.id, x])) };
const fallback: Answer = { blocks: [{ type: 'text', text: 'Lead.' }, { type: 'people', title: 'People', people: [{ personId: 'a', reason: 'Built it', sourceUrl: null }] }], followUps: [] };
const stats = { type: 'stats', items: [{ label: 'Known', value: 2 }, { label: 'One hop', value: 3, caption: 'via friends' }] };

describe('composable block schema', () => {
  test('accepts valid blocks and rejects invalid or unknown ones', () => {
    expect(checkGenBlock(stats).ok).toBe(true);
    expect(checkGenBlock({ type: 'stats', items: [{ label: 'Only one', value: 1 }] }).ok).toBe(false); // 2-4 tiles
    expect(checkGenBlock({ ...stats, extra: true }).ok).toBe(false); // strict: no extra keys
    expect(checkGenBlock({ type: 'bars', title: 'T', items: [{ label: 'x', value: -1 }, { label: 'y', value: 2 }] }).ok).toBe(false);
    expect(checkGenBlock({ type: 'callout', icon: 'rocket', text: 'hi' }).ok).toBe(false);
    expect(checkGenBlock({ type: 'hologram' }).ok).toBe(false);
  });
  test('ids must be on the map: steps and minimap drop what is not, optional refs are cleared', () => {
    expect(checkGenBlock({ type: 'steps', title: 'Plan', steps: [{ personId: 'ghost', action: 'Ask' }] }, g).ok).toBe(false);
    const mm = checkGenBlock({ type: 'minimap', caption: 'See', refs: [{ kind: 'person', id: 'a' }, { kind: 'person', id: 'ghost' }] }, g);
    expect(mm.ok && mm.block.type === 'minimap' && mm.block.refs).toEqual([{ kind: 'person', id: 'a' }]);
    const ch = checkGenBlock({ type: 'chips', chips: [{ label: 'X', ask: 'Who?', ref: { kind: 'event', id: 'nope' } }] }, g);
    expect(ch.ok && ch.block.type === 'chips' && ch.block.chips[0].ref).toBeNull();
  });
  test('sanitizeBlocks drops invalid composable blocks and leaves the older blocks untouched', () => {
    const out = sanitizeBlocks({ blocks: [fallback.blocks[0], stats, { type: 'stats', items: [] }, fallback.blocks[1]], followUps: [] }, g);
    expect(out.blocks.map((b) => (b as Block).type)).toEqual(['text', 'stats', 'people']);
    expect(out.blocks[2]).toBe(fallback.blocks[1]);
  });
  test('passStats counts pass strengths and passes the passes block through sanitize unchanged', () => {
    const passes = { type: 'passes', title: 'T', passes: [{ strength: 'hung out' }, { strength: 'talked' }, { strength: 'talked' }] } as never as Block;
    const b = passStats([passes]);
    expect(b?.type === 'stats' && b.items.map((i) => i.value)).toEqual([1, 2, 0]);
    expect(sanitizeBlocks({ blocks: [passes] }, g).blocks[0]).toBe(passes);
    expect(passStats([{ ...passes, followUp: {} } as never])).toBeNull();
  });
  test('doorStats counts the three tiers', () => {
    const b = doorStats({ known: [{}] as never, oneHop: [{}, {}] as never, outside: [] });
    expect(b?.type === 'stats' && b.items.map((i) => i.value)).toEqual([1, 2]); // zero tiers are left out
    expect(doorStats({ known: [{}, {}] as never, oneHop: [], outside: [] })).toBeNull(); // one tier: no strip
  });
});

describe('composeLayout and composeAnswer', () => {
  const reply = (...texts: string[]): ComposeCall => { let i = 0; return async () => texts[Math.min(i++, texts.length - 1)]; };
  const chips = { type: 'chips', chips: [{ label: 'More', ask: 'Who else?' }] };
  test('places valid blocks at their anchors; built blocks keep their order and the lead stays first', async () => {
    const r = await composeLayout({ question: 'q', toolLog: [], g, call: reply(JSON.stringify({ layout: [stats, { after: 'people' }, chips] })) });
    expect(r).toMatchObject({ composed: true, repaired: false });
    const c = await composeAnswer(fallback, Promise.resolve(r));
    expect(c.answer.blocks.map((b) => b.type)).toEqual(['text', 'stats', 'people', 'chips']);
  });
  test('repairs once, then falls back to the built layout', async () => {
    const fixed = await composeLayout({ question: 'q', toolLog: [], g, call: reply('not json', JSON.stringify({ layout: [stats] })) });
    expect(fixed).toMatchObject({ composed: true, repaired: true });
    const bad = await composeLayout({ question: 'q', toolLog: [], g, call: reply('not json', JSON.stringify({ layout: [{ type: 'stats', items: [] }] })) });
    expect(bad).toMatchObject({ composed: false, repaired: true, placed: [] });
    expect((await composeAnswer(fallback, Promise.resolve(bad))).answer).toBe(fallback);
  });
  test('keeps the built layout when the composed one is not ready within the budget', async () => {
    const never = new Promise<never>(() => {});
    const r = await composeAnswer(fallback, never, 30);
    expect(r).toMatchObject({ composed: false, reason: 'over budget' });
    expect(r.answer).toBe(fallback);
  });
  test('a missing anchor puts the block at the end; unknown anchors are errors', () => {
    expect(placeBlocks(fallback.blocks, [{ after: 'door', block: stats as never }]).map((b) => b.type)).toEqual(['text', 'people', 'stats']);
    expect(readLayout({ layout: [{ after: 'sky' }] }).errors).toHaveLength(1);
  });
});
