'use client';
/**
 * The world's JS chunk goes first. On a slow link it used to wait behind graph polls, portraits and
 * event details; now it is requested as soon as the app's code runs, and the extras (portraits, event
 * details, agenda, city listings) wait until it has arrived (or failed: nothing waits forever).
 */
type WorldModule = typeof import('@/world/renderer');

let chunk: Promise<WorldModule> | null = null;
let done = false;
const waiting = new Set<() => void>();

const finish = () => {
  if (done) return;
  done = true;
  for (const f of waiting) f();
  waiting.clear();
};

/** The world chunk (requested once, on first call). */
export function worldChunk(): Promise<WorldModule> {
  if (!chunk) {
    chunk = import('@/world/renderer');
    chunk.then(finish, finish);
  }
  return chunk;
}

export const chunkLoaded = () => done;

/** Resolves once the world chunk has loaded (or failed). A page with no world (an intro link) waits
 * at most a moment. */
let noWorld: ReturnType<typeof setTimeout> | null = null;
export const afterChunk = (): Promise<void> => {
  if (done) return Promise.resolve();
  if (!chunk && !noWorld && typeof window !== 'undefined') noWorld = setTimeout(() => { if (!chunk) finish(); }, 1500);
  return new Promise((r) => waiting.add(r));
};

/** For useSyncExternalStore. */
export const subscribeChunk = (cb: () => void) => {
  if (done) return () => {};
  waiting.add(cb);
  return () => { waiting.delete(cb); };
};
