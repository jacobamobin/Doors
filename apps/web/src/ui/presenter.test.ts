import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setHeld, shiftClock, usePresenter, vnow } from '../state/presenter';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('the launch clock stands still while held and resumes where it stopped', async () => {
  setHeld(true);
  assert.equal(usePresenter.getState().held, true);
  const a = vnow();
  await wait(40);
  assert.equal(vnow(), a);
  setHeld(false);
  const b = vnow();
  assert.ok(b - a < 15, `resumed ${b - a} ms later than it stopped`);
});

test('stepping moves the clock forward and back', () => {
  setHeld(true);
  const a = vnow();
  shiftClock(2500);
  assert.ok(Math.abs(vnow() - (a + 2500)) < 1e-6);
  shiftClock(-4000);
  assert.ok(Math.abs(vnow() - (a - 1500)) < 1e-6);
  setHeld(false);
});
