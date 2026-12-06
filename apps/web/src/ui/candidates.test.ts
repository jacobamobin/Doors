import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeCandidateList } from '../state/candidates';

const c = (id: string, empty = false) => ({ id, name: id, photoUrl: null, headline: null, devpost: null, github: null, sources: [], ...(empty ? { empty: true } : {}) }) as never;

test('a later list adds new people in place, before "None of these"', () => {
  const have = [c('a'), c('b'), c('empty', true)];
  const next = mergeCandidateList(have, [c('b'), c('c'), c('a'), c('d'), c('empty', true)]);
  assert.deepEqual(next.map((x: { id: string }) => x.id), ['a', 'b', 'c', 'd', 'empty']);
});

test('nothing new keeps the same list', () => {
  const have = [c('a'), c('empty', true)];
  assert.equal(mergeCandidateList(have, [c('a'), c('empty', true)]), have);
});
