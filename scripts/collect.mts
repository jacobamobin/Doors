// Overnight collector: the same TELUS GPU agents as the live swarm, at a polite width (BATCH_WIDTH, default 48), until stopped.
// Order: HackAI people (a), Jacob's collaborators (b), their collaborators (c), then the rest of the stored corpus. Resumable:
// whatever an agent already finished (a done agent_<role>:<target> row) is skipped. Yields fully to any live run.
// Stops at COLLECT_MAX_DB_GB (6) of database or a spend cap: COLLECT_EXA_USD 10, COLLECT_FIRECRAWL_CREDITS 20000 (key-wide balance), paced to last
// until COLLECT_UNTIL (next 09:00 Toronto) at most COLLECT_MAX_PER_MIN (30) credits a minute. Run from rooms/: tsx --env-file=.env scripts/collect.mts
import { randomUUID } from 'node:crypto';
import { setDbInflight, publishInflight, brightStats, BRIGHT_MAX, BrightBudget, brightConfigured, readSocialProfile, socialBacklog, BATCH_WIDTH, CreditPacer, SpendGuard, agentTotals, gpu, gpuConfigured, gpuStats, runBatch, seedA, seedB, seedC, sql } from '../packages/core/src/index';

const realFetch = globalThis.fetch;
let openrouter = 0;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  if (/openrouter\.ai/.test(String(input instanceof Request ? input.url : input))) { openrouter++; throw new Error('OpenRouter is not allowed in the collector'); }
  return realFetch(input, init);
}) as typeof fetch;

const MAX_DB = Number(process.env.COLLECT_MAX_DB_GB ?? 6) * 1024 ** 3;
/** The next 09:00 in Toronto (or COLLECT_UNTIL). */
function nextNineToronto(now = new Date()): number {
  if (process.env.COLLECT_UNTIL) return Date.parse(process.env.COLLECT_UNTIL);
  const [h, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now).split(':').map(Number);
  const mins = (9 * 60 - (h * 60 + m) + 1440) % 1440 || 1440;
  return now.getTime() + mins * 60_000 - now.getSeconds() * 1000;
}
const UNTIL = nextNineToronto();
const FC_CREDITS = Number(process.env.COLLECT_FIRECRAWL_CREDITS ?? 20_000);
const pacer = new CreditPacer({ credits: FC_CREDITS, until: UNTIL, maxPerMin: Number(process.env.COLLECT_MAX_PER_MIN ?? 30), burst: 20 });
const night = new SpendGuard({ searches: Number(process.env.COLLECT_SEARCHES ?? 2000), scrapes: Number(process.env.COLLECT_FIRECRAWL ?? 14_000), exaUsd: Number(process.env.COLLECT_EXA_USD ?? 10) }, undefined, pacer);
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
const t0 = Date.now();
// The pacer counts what every process on the key spent (the worker and the prewarm too), so the collector slows down when they spend.
let keyUsed = 0;
setInterval(async () => { const fc = await fcRemaining(); if (fcStart != null && fc != null) { keyUsed = fcStart - fc; pacer.sync(keyUsed); } }, 60_000);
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
    log(`status: ${t.agentRuns} agent runs (${Object.entries(t.byRole).map(([k, v]) => `${k} ${v}`).join(', ')}), ${t.pagesRead} pages, ${t.tiesAdded} verified ties, ${t.rolesAdded} roles, ${t.eventRolesAdded} event roles, ${t.sponsorsAdded} sponsors, verifier rejected ${t.verifierRejected}/${t.verifierChecked}, ${t.tokensOnTelus} tokens on TELUS | this process: ${gpuStats.calls} calls, ${gpuStats.busy} busy, searches ${night.searches} paid / ${night.cachedSearches} from cache / ${night.heldSearches} held, scrapes ${night.scrapes}, Firecrawl ${pacer.used} credits used key-wide (${(keyUsed / Math.max(1, (Date.now() - t0) / 60_000)).toFixed(1)}/min, pace now ${pacer.rate().toFixed(1)}/min to last until ${new Date(UNTIL).toISOString().slice(11, 16)}Z), Exa $${night.exaUsd.toFixed(2)} | slots ${gpu.inflight}/${Math.min(BATCH_WIDTH, gpu.width)} | Bright Data ${brightStats.requests}/${BRIGHT_MAX} requests (${brightStats.ok} ok, ${brightStats.blocked + brightStats.failed + brightStats.timeouts} blocked; social ${social.read} read, ${social.blocked} blocked, ${social.posts} posts, ${social.thumbs} previews${social.note ? `, ${social.note}` : ''}) | DB ${gb(await dbBytes())} (started ${gb(startBytes)}) | OpenRouter ${openrouter}`);
  } catch (e) { log('status failed', String(e).slice(0, 120)); }
}

// Yield fully to any live run: while one is going, the limiter gives batch lanes no slot.
let liveSeen = false;
setInterval(async () => {
  try {
    // A live run, or a session picked moments ago whose run the worker is about to claim: yield before the claim, not after it.
    const [r] = await db`select (select count(*) from jobs where kind = 'swarm_run' and status = 'running' and locked_at > now() - interval '5 minutes')::int
      + (select count(*) from sessions s where s.status <> 'prewarm' and s.created_at > now() - interval '5 minutes'
          and not exists (select 1 from jobs j where j.dedupe_key = 'swarm_run:' || s.id::text and j.status = 'done'))::int as n`;
    const live = (r.n as number) > 0;
    // A person typing a name, picking, or in a live run: no GPU slot for batch lanes, one database query at a time, the social backlog waits.
    if (live !== liveSeen) { gpu.live(live ? 1 : -1); setDbInflight(live ? 1 : undefined); liveSeen = live; log(live ? 'live session: collector paused (GPU, DB 1, social)' : 'live session over: collector resumes'); }
  } catch { /* keep the last state */ }
}, 500);
// Our calls in flight, published every second: the worker counts them against the shared GPU ceiling.
setInterval(() => { publishInflight('collector', gpu.inflight, db as never).catch(() => null); }, 1000);
setInterval(() => { if (gpu.inflight) log(`gpu slots in use ${gpu.inflight}/${Math.min(BATCH_WIDTH, gpu.width)}${gpu.clampedFor ? ` (clamped: ${gpu.clampedFor})` : ''}`); }, 10_000);
setInterval(status, 180_000);
setInterval(async () => { stop ??= await check(); }, 30_000);

if (!gpuConfigured()) throw new Error('QWEN_BASE_URL is not set');

// Social profiles in the background (Bright Data, public data only): person_links handles never read, viewers first, then the people they
// know, HackAI Toronto, one hop, the rest. brightProfile paces starts (BRIGHTDATA_PER_MINUTE) and stops at BRIGHT_MAX; one at a time here.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const social = { read: 0, blocked: 0, posts: 0, thumbs: 0, note: '' };
const collectorBright = new BrightBudget(BRIGHT_MAX);
/** Copies Bright Data post previews (often short-lived CDN links) into post_thumbs: at most 480 px WebP under 60 KB, served by /api/posts/:id/thumb. */
async function copyThumbs() {
  const rows = await db<{ id: string; thumb_url: string }[]>`select p.id, p.thumb_url from event_posts p where p.source = 'brightdata' and not p.hidden and p.thumb_url like 'https://%'
    and not exists (select 1 from post_thumbs t where t.post_id = p.id) and p.created_at > now() - interval '3 days' order by p.created_at desc limit 20`.catch(() => []);
  const sharp = rows.length ? (await import('sharp')).default : null;
  for (const r of rows) {
    try {
      const res = await fetch(r.thumb_url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) { await db`update event_posts set thumb_url = null where id = ${r.id}`.catch(() => null); continue; }
      const raw = Buffer.from(await res.arrayBuffer());
      if (raw.length > 8_000_000) continue;
      let q = 62, out = await sharp!(raw).rotate().resize({ width: 480, withoutEnlargement: true }).webp({ quality: q }).toBuffer();
      while (out.length > 60_000 && q > 25) { q -= 12; out = await sharp!(raw).rotate().resize({ width: 400, withoutEnlargement: true }).webp({ quality: q }).toBuffer(); }
      if (out.length > 60_000) continue;
      const meta = await sharp!(out).metadata();
      await db`insert into post_thumbs (post_id, mime, bytes, width, source_url) values (${r.id}, 'image/webp', ${out}, ${meta.width ?? null}, ${r.thumb_url}) on conflict (post_id) do nothing`;
      social.thumbs++;
    } catch { /* next one */ }
  }
}
void (async () => {
  if (!brightConfigured() || process.env.COLLECT_SOCIAL === '0') { social.note = 'off'; return; }
  while (!stop && collectorBright.can()) {
    let batch: Awaited<ReturnType<typeof socialBacklog>> = [];
    try { batch = await socialBacklog(20); } catch (e) { social.note = `backlog unavailable (${String(e).slice(0, 80)}): is migration 0022 applied?`; await sleep(300_000); continue; }
    if (!batch.length) { social.note = 'backlog empty'; await copyThumbs(); await sleep(300_000); continue; }
    for (const l of batch) {
      if (stop || !collectorBright.can()) break;
      while (liveSeen && !stop) await sleep(1000);
      const r = await readSocialProfile(l.url, { budget: collectorBright, process: 'collector' }).catch(() => null);
      if (r?.status === 'ok') { social.read++; social.posts += r.posts; } else if (r?.status === 'blocked') social.blocked++;
    }
    await copyThumbs();
  }
  social.note ||= collectorBright.can() ? 'stopped' : `cap ${BRIGHT_MAX} reached`;
})();
const a = await seedA();
const ab = new Set(a.map((s) => s.id));
const b = await seedB(JACOB_SESSION, ab);
for (const s of b) ab.add(s.id);
const c = await seedC([...ab], ab, 1500);
log(`seeds: a=${a.length}, b=${b.length}, c=${c.length}; width ${BATCH_WIDTH}; stops at ${gb(MAX_DB)} or the spend caps; Firecrawl ${FC_CREDITS} credits paced to ${new Date(UNTIL).toISOString()} (${pacer.rate().toFixed(1)}/min); DB now ${gb(startBytes)}`);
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
