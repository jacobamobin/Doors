import { PgJobStore, readExternalInflight, gpu, gpuStats, gpuConfigured, runJob, sessionsNeedingRun, sql, startLiveRun, SWARM_SECONDS, SWARM_WIDTH, withDbPriority } from '@rooms/core';
import { handlers } from './handlers/index';

const db = sql();
// A database restart or a dropped connection must not end the worker: log it and keep going (claims retry with backoff below).
const transient = (e: unknown) => /CONNECTION_|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|57P0[13]|terminating connection|Connection terminated|socket hang up|getaddrinfo/i.test(String((e as Error)?.message ?? e) + String((e as { code?: string })?.code ?? ''));
process.on('unhandledRejection', (e) => { console.error(transient(e) ? 'database blip (kept running):' : 'unhandled rejection (kept running):', String(e).slice(0, 200)); });
process.on('uncaughtException', (e) => { if (transient(e)) { console.error('database blip (kept running):', String(e).slice(0, 200)); return; } console.error('fatal', e); process.exit(1); });
let now: unknown;
for (let wait = 1000; ; wait = Math.min(wait * 2, 30_000)) {
  try { [{ now }] = await db`select now()`; break; } catch (e) { console.error(`database not reachable, retrying in ${wait / 1000} s:`, String(e).slice(0, 120)); await new Promise((r) => setTimeout(r, wait)); }
}
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 32);
console.log('worker up', now, `concurrency=${concurrency}`);

const store = new PgJobStore();
let stopping = false;
process.on('SIGTERM', () => (stopping = true));
process.on('SIGINT', () => (stopping = true));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let running = 0;
let claimFails = 0;
/** Job kinds a person is waiting on: they run in the database priority lane. Declared before the loop below, which uses it. */
const PRIORITY = new Set(['resolve_candidates']);
let ran = 0;

const reaper = setInterval(async () => {
  try {
    const n = await store.reapStale(5 * 60_000, 3);
    if (n) console.log(`reaped ${n} stale jobs`);
  } catch (e) { console.error('reap failed', String(e)); }
}, 60_000);

// The GPU swarm (docs/swarm.md): every picked session gets one live run (SWARM_WIDTH lanes for SWARM_SECONDS) on the TELUS GPU,
// outside the job loop's slots. Ready never waits on it: its rows sit at depth 3.
const liveRuns = new Set<string>();
// The collector's calls in flight count against the same GPU ceiling (it publishes them every second; it also pauses for live runs).
const externalPoll = setInterval(async () => { try { gpu.external = await readExternalInflight(db as never); } catch { gpu.external = 0; } }, 1000);
const swarmLoop = gpuConfigured() && process.env.SWARM_OFF !== '1' ? setInterval(async () => {
  if (stopping) return;
  try {
    for (const s of await sessionsNeedingRun()) {
      if (liveRuns.has(s.id)) continue;
      liveRuns.add(s.id);
      const t0 = Date.now();
      void startLiveRun(s.id, s.person_id).then((st) => { if (st) console.log(`swarm ${s.id.slice(0, 8)}: ${st.tasks} agent tasks, ${st.tokens} tokens, ${st.ties} ties, ${st.roles} roles in ${Math.round((Date.now() - t0) / 1000)} s (${st.endedBy})`); })
        .catch((e) => console.error('swarm failed', String(e))).finally(() => liveRuns.delete(s.id));
    }
  } catch (e) { console.error('swarm poll failed', String(e).slice(0, 200)); }
}, 500) : null;
if (swarmLoop) console.log(`swarm on: ${SWARM_WIDTH} lanes for ${SWARM_SECONDS} s per session (SWARM_OFF=1 turns it off)`);
// Model Hub is shared: log our slots in use every 10 s while the GPU is busy.
const slotLog = setInterval(() => {
  if (gpu.inflight || liveRuns.size) console.log(`gpu slots in use ${gpu.inflight}/${gpu.width} (cap ${gpu.cap})${gpu.clampedFor ? `, clamped: ${gpu.clampedFor}` : ''}; calls ${gpuStats.calls}, busy ${gpuStats.busy}, tokens ${gpuStats.promptTokens + gpuStats.completionTokens}`);
}, 10_000);

// One dispatcher claims jobs while there is capacity; each job runs on its own.
while (!stopping) {
  if (running >= concurrency) { await sleep(50); continue; }
  let claimed = false;
  try {
    running++;
    claimed = await runOneDetached();
  } catch (e) {
    running--;
    // Back off while the database is away (a restart takes a minute or two), then pick up where the queue is.
    claimFails++;
    const wait = Math.min(30_000, 1000 * 2 ** Math.min(claimFails, 5));
    console.error(`claim failed (${claimFails}), retrying in ${wait / 1000} s:`, String(e).slice(0, 160));
    await sleep(wait);
    continue;
  }
  claimFails = 0;
  if (!claimed) await sleep(400);
}

/** Starts one job without waiting for it. Returns false when the queue was empty. */
async function runOneDetached(): Promise<boolean> {
  // Claims and name lookups never wait behind a live run's queued queries.
  const job = await withDbPriority(() => store.claim());
  if (!job) { running--; return false; }
  void (PRIORITY.has(job.kind) ? withDbPriority(() => runJob(store, handlers, job)) : runJob(store, handlers, job))
    .catch((e) => console.error('job crashed', job.kind, String(e)))
    .finally(() => { running--; ran++; });
  return true;
}

console.log(`draining ${running} running jobs`);
while (running > 0) await sleep(200);
clearInterval(reaper);
if (swarmLoop) clearInterval(swarmLoop);
clearInterval(slotLog);
clearInterval(externalPoll);
while (liveRuns.size) await sleep(200);
await db.end();
console.log('worker stopped, jobs run:', ran);
// Every timer above is cleared and the pool is closed; exit anyway so a timer or socket left open in a library never holds the process.
process.exit(0);
