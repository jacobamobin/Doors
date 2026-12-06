import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitMentions } from './mentionText';

const m = (name: string, id: string) => ({ name, id, kind: 'person' as const });

test('mentions: only the names core returned are linked, longest first, whole words', () => {
  const parts = splitMentions('Ask Aathithya Ananth, then Aathithya again; not Aathithyas.', [m('Aathithya', 'a'), m('Aathithya Ananth', 'a')]);
  assert.deepEqual(parts, ['Ask ', m('Aathithya Ananth', 'a'), ', then ', m('Aathithya', 'a'), ' again; not Aathithyas.']);
});

test('mentions: no mentions leaves the text alone', () => {
  assert.deepEqual(splitMentions('David Vu is here', []), ['David Vu is here']);
});
