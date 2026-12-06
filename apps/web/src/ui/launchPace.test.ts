import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paced } from './launchPace';

test('launch pacing: a late batch of recalled pages starts showing at once', () => {
  const t0 = 10_000;
  // one page at 1 s schedules the stream to its end (5 s)
  paced(t0, ['a'], t0 + 1000, 5000);
  // 107 recalled pages land at 4 s: the first is due now, not after the earlier batch's end
  const ids = ['a', ...Array.from({ length: 107 }, (_, i) => `r${i}`)];
  const now = t0 + 4000;
  const { at } = paced(t0, ids, now, 5000);
  const shown = ids.filter((id) => (at.get(id) ?? Infinity) <= now);
  assert.ok(shown.includes('a'));
  assert.ok(shown.includes('r0'));
  // and they are all in within 1.2 s
  assert.ok(ids.every((id) => (at.get(id) ?? Infinity) <= now + 1200));
});
