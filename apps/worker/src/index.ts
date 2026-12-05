import { PgJobStore, runJob, sql } from '@rooms/core';
import { handlers } from './handlers/index';

const db = sql();
const [{ now }] = await db`select now()`;
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 32);
console.log('worker up', now, `concurrency=${concurrency}`);

const store = new PgJobStore();
let stopping = false;
process.on('SIGTERM', () => (stopping = true));
process.on('SIGINT', () => (stopping = true));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let running = 0;
let ran = 0;

const reaper = setInterval(async () => {
  try {
    const n = await store.reapStale(5 * 60_000, 3);
    if (n) console.log(`reaped ${n} stale jobs`);
  } catch (e) { console.error('reap failed', String(e)); }
}, 60_000);

// One dispatcher claims jobs while there is capacity; each job runs on its own.
while (!stopping) {
  if (running >= concurrency) { await sleep(50); continue; }
  let claimed = false;
  try {
    running++;
    claimed = await runOneDetached();
  } catch (e) {
    running--;
    console.error('claim failed', String(e));
    await sleep(2000);
    continue;
  }
  if (!claimed) await sleep(400);
}

/** Starts one job without waiting for it. Returns false when the queue was empty. */
async function runOneDetached(): Promise<boolean> {
  const job = await store.claim();
  if (!job) { running--; return false; }
  void runJob(store, handlers, job)
    .catch((e) => console.error('job crashed', job.kind, String(e)))
    .finally(() => { running--; ran++; });
  return true;
}

console.log(`draining ${running} running jobs`);
while (running > 0) await sleep(200);
clearInterval(reaper);
await db.end();
console.log('worker stopped, jobs run:', ran);
