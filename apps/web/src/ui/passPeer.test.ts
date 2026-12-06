import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dwellStep, startDwell } from '../state/passPeer';

test('a pass needs one continuous stretch in range', () => {
  const at = (metres: number, t: number) => ({ peerId: 'p', metres, at: t });
  let s = startDwell();
  s = dwellStep(s, at(100, 0), 3000);
  s = dwellStep(s, at(30, 1000), 3000);
  assert.equal(s.inRangeMs, 0);
  s = dwellStep(s, at(20, 2500), 3000);
  assert.equal(s.inRangeMs, 1500);
  s = dwellStep(s, at(60, 3000), 3000); // left range: starts over
  assert.equal(s.inRangeMs, 0);
  assert.equal(s.passed, false);
  s = dwellStep(s, at(10, 3500), 3000);
  s = dwellStep(s, at(10, 6600), 3000);
  assert.equal(s.passed, true);
});
