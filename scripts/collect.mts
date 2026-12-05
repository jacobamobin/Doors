// Overnight collector: the same TELUS GPU agents as the live swarm, at a polite width (BATCH_WIDTH, default 48), until stopped.
// Order: HackAI people (a), Jacob's collaborators (b), their collaborators (c), then the rest of the stored corpus. Resumable:
// whatever an agent already finished (a done agent_<role>:<target> row) is skipped. Yields fully to any live run.
// Stops at COLLECT_MAX_DB_GB (6) of database or a spend cap: COLLECT_EXA_USD 10, COLLECT_FIRECRAWL_CREDITS 20000 (key-wide balance).
// Run from rooms/: tsx --env-file=.env scripts/collect.mts      (SWARM_OFF=1 stops it at the next check)
import { randomUUID } from 'node:crypto';
import { BATCH_WIDTH, SpendGuard, agentTotals, gpu, gpuConfigured, gpuStats, runBatch, seedA, seedB, seedC, sql } from '../packages/core/src/index';

const realFetch = globalThis.fetch;
let openrouter = 0;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  if (/openrouter\.ai/.test(String(input instanceof Request ? input.url : input))) { openrouter++; throw new Error('OpenRouter is not allowed in the collector'); }
  return realFetch(input, init);
}) as typeof fetch;

const MAX_DB = Number(process.env.COLLECT_MAX_DB_GB ?? 6) * 1024 ** 3;
const night = new SpendGuard({ searches: Number(process.env.COLLECT_SEARCHES ?? 2000), scrapes: Number(process.env.COLLECT_FIRECRAWL ?? 14_000), exaUsd: Number(process.env.COLLECT_EXA_USD ?? 10) });
const JACOB_SESSION = '8287b9d6-1696-4562-867c-b666930b5b7e';
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(0, 19), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const db = sql();
process.on('unhandledRejection', (e) => log('kept running after:', String(e).slice(0, 160)));

let stop: string | null = null;
async function dbBytes(): Promise<number | null> {
  try { const [r] = await db`select pg_database_size(current_database())::bigint as b`; return Number(r.b); } catch { return null; }
}
const startBytes = await dbBytes();
// Firecrawl backstop in credits (searches cost credits too): the key's own balance, which every process on the key draws from.
async function fcRemaining(): Promise<number | null> {
  try {
    const r = await realFetch('https://api.firecrawl.dev/v2/team/credit-usage', { headers: { authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}` }, signal: AbortSignal.timeout(15_000) });
    return ((await r.json()) as { data?: { remainingCredits?: number } }).data?.remainingCredits ?? null;
  } catch { return null; }
}
const fcStart = await fcRemaining();
const FC_CREDITS = Number(process.env.COLLECT_FIRECRAWL_CREDITS ?? 20_000);
const gb = (b: number | null) => (b == null ? '?' : `${(b / 1024 ** 3).toFixed(2)} GB`);
async function check(): Promise<string | null> {
  if (process.env.SWARM_OFF === '1') return 'SWARM_OFF=1';
  if (openrouter) return 'an OpenRouter call was attempted';
  const b = await dbBytes();
  if (b != null && b >= MAX_DB) return `database reached ${gb(b)}`;
  if (night.exaUsd >= night.caps.exaUsd) return `Exa cap ($${night.caps.exaUsd})`;
  if (night.scrapes >= night.caps.scrapes) return `Firecrawl cap (${night.caps.scrapes} scrapes)`;
  const fc = await fcRemaining();
  if (fcStart != null && fc != null && fcStart - fc >= FC_CREDITS) return `Firecrawl credit cap (${fcStart - fc} used of ${FC_CREDITS}, all processes on the key)`;
  return null;
}
async function status() {
  try {
    const t = await agentTotals();
    log(`status: ${t.agentRuns} agent runs (${Object.entries(t.byRole).map(([k, v]) => `${k} ${v}`).join(', ')}), ${t.pagesRead} pages, ${t.tiesAdded} verified ties, ${t.rolesAdded} roles, ${t.eventRolesAdded} event roles, ${t.sponsorsAdded} sponsors, verifier rejected ${t.verifierRejected}/${t.verifierChecked}, ${t.tokensOnTelus} tokens on TELUS | this process: ${gpuStats.calls} calls, ${gpuStats.busy} busy, searches ${night.searches}, scrapes ${night.scrapes}, Firecrawl credits used ${fcStart != null ? fcStart - ((await fcRemaining()) ?? fcStart) : '?'} (key-wide), Exa $${night.exaUsd.toFixed(2)} | slots ${gpu.inflight}/${gpu.width} | DB ${gb(await dbBytes())} (started ${gb(startBytes)}) | OpenRouter ${openrouter}`);
  } catch (e) { log('status failed', String(e).slice(0, 120)); }
}

// Yield fully to any live run: while one is going, the limiter gives batch lanes no slot.
let liveSeen = false;
setInterval(async () => {
  try {
    const [r] = await db`select count(*)::int n from jobs where kind = 'swarm_run' and status = 'running' and locked_at > now() - interval '5 minutes'`;
    const live = (r.n as number) > 0;
    if (live !== liveSeen) { gpu.live(live ? 1 : -1); liveSeen = live; log(live ? 'live run: collector paused' : 'live run over: collector resumes'); }
  } catch { /* keep the last state */ }
}, 1000);
setInterval(() => { if (gpu.inflight) log(`gpu slots in use ${gpu.inflight}/${gpu.width}${gpu.clampedFor ? ` (clamped: ${gpu.clampedFor})` : ''}`); }, 10_000);
setInterval(status, 180_000);
setInterval(async () => { stop ??= await check(); }, 30_000);

if (!gpuConfigured()) throw new Error('QWEN_BASE_URL is not set');
const a = await seedA();
const ab = new Set(a.map((s) => s.id));
const b = await seedB(JACOB_SESSION, ab);
for (const s of b) ab.add(s.id);
const c = await seedC([...ab], ab, 1500);
log(`seeds: a=${a.length}, b=${b.length}, c=${c.length}; width ${BATCH_WIDTH}; stops at ${gb(MAX_DB)} or the spend caps; DB now ${gb(startBytes)}`);
const seeds = [...a, ...b, ...c].map((s) => s.id);

// Survive blips: an unreachable endpoint or a dropped database ends one pass; the next starts after a backoff and resumes (done work is skipped).
for (let wait = 15_000; !(stop ??= await check()); ) {
  const runId = randomUUID();
  log(`pass ${runId.slice(0, 8)} starting`);
  try {
    const st = await runBatch(runId, BATCH_WIDTH, seeds, async () => !!(stop ??= await check()), log, night);
    log('pass ended', JSON.stringify(st));
    if (st.endedBy === 'done') { log('nothing left to read'); break; }
    if (st.endedBy === 'endpoint unreachable') { log(`endpoint unreachable, retrying in ${wait / 1000} s`); await sleep(wait); wait = Math.min(wait * 2, 600_000); continue; }
    wait = 15_000;
  } catch (e) {
    log(`pass failed (${String(e).slice(0, 160)}), retrying in ${wait / 1000} s`);
    await sleep(wait); wait = Math.min(wait * 2, 600_000);
  }
}
await status();
log(`collector stopped: ${stop ?? 'done'}; OpenRouter calls ${openrouter}`);
process.exit(0);
