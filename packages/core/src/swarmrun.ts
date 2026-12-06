import { randomUUID } from 'node:crypto';
import { sql } from './sql';
import { gpu, GpuDown, gpuConfigured, gpuLabel, gpuModel, gpuStats, type Lane } from './gpu';
import { Frontier, taskKey, type Task } from './frontier';
import { SpendGuard, LIVE_CAPS } from './toolagent';
import type { Page } from './fetch';
import { SOURCE_CAPS } from './personsources';
import { BrightBudget } from './brightdata';
import { brightRequestsAllTime } from './socialstore';
import { RunMeter, type MeterSnapshot } from './meter';
import { flushAgentWrites, pageTasks, personTasks, sourcesTask, runTask, answerOverPages, type SwarmFinding } from './agents';
import type { StoredPage } from './agentroles';

/** Seconds a live run keeps going and how many lanes it may use (docs/swarm.md). */
export const SWARM_SECONDS = Number(process.env.SWARM_SECONDS ?? 120);
export const SWARM_WIDTH = Number(process.env.SWARM_WIDTH ?? 128);
/** How far out a run may go (rings of people), and how many people one neighbourhood read covers. */
const MAX_HOP = Number(process.env.SWARM_MAX_HOP ?? 6);
const RING_CHUNK = 60;
/** Lanes per GPU slot: a lane spends part of each task in tools (DB reads, fetches), so a few more lanes than GPU slots keep every slot busy.
 * GPU calls in flight stay under the limiter's width and ceiling whatever this is (extra lanes queue for a slot). */
const LANE_FACTOR = Math.max(1, Number(process.env.SWARM_LANE_FACTOR ?? 1.5));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Live runs redo work finished more than this long ago (a judge runs the same name again: the run must still work). Batch: never. */
const REDO_MINUTES = Number(process.env.SWARM_REDO_MINUTES ?? 60);
/** Keys from `tasks` that an agent already finished in an earlier run (for a live run: within the last REDO_MINUTES). */
async function doneKeys(tasks: Task[], live = false): Promise<Set<string>> {
  if (!tasks.length) return new Set();
  const keys = [...new Set(tasks.map((t) => `agent_${t.role}:${t.target}`))];
  // Personal sources are read again after 14 days (profiles change); everything else once.
  const rows = await sql()`select dedupe_key from jobs where status = 'done' and dedupe_key = any(${keys}::text[])
    and (dedupe_key not like 'agent\\_sources:%' or finished_at > now() - interval '14 days')
    and (${!live} or finished_at > now() - make_interval(mins => ${REDO_MINUTES}))`;
  return new Set(rows.map((r) => (r.dedupe_key as string).replace(/^agent_([a-z]+):/, '$1|')));
}
/** Page tasks whose page has a stored copy (a live lane never waits on a host's 1 request/s pacing: unstored pages are the batch's). */
async function storedOnly(tasks: Task[]): Promise<Task[]> {
  const urls = [...new Set(tasks.filter((t) => t.url && !t.personId).map((t) => t.url!))];
  if (!urls.length) return tasks;
  const rows = await sql()`select url from sources where url = any(${urls}::text[]) and length(coalesce(markdown, '')) > 200`;
  const ok = new Set(rows.map((r) => r.url as string));
  return tasks.filter((t) => !t.url || t.personId || ok.has(t.url));
}
async function pushAll(f: Frontier, tasks: Task[], live = false): Promise<number> {
  if (live) tasks = await storedOnly(tasks.filter((t) => !f.has(t)));
  const fresh = tasks.filter((t) => !f.has(t));
  f.markDone(await doneKeys(fresh, live));
  let n = 0;
  for (const t of fresh) if (f.push(t)) n++;
  return n;
}

/** The event's people (HackAI Toronto attendees and hosts; SWARM_EVENT_ID), most connected first, not yet seen. */
const EVENT_ID = process.env.SWARM_EVENT_ID ?? '2ea644e0-23f8-49e1-876c-5641d199fbf1';
async function eventPeople(seen: Set<string>): Promise<string[]> {
  const rows = await sql()`select e.src_id as id, count(*)::int n from edges e join events ev on ev.id = e.dst_id join people p on p.id = e.src_id
    where e.dst_kind = 'event' and not e.hidden and not p.hidden and (ev.id = ${EVENT_ID} or ev.merged_into = ${EVENT_ID}
      or (ev.merged_into is null and (ev.url ilike '%hackai-to%.devpost.com%' or ev.url = 'https://luma.com/hackaistan')))
    group by 1 order by 2 desc limit 400`.catch(() => []);
  return rows.map((r) => r.id as string).filter((id) => !seen.has(id));
}

/** People and pages around a set of people: their own pages, their teammates (with tie counts), and their events. */
async function around(personIds: string[], hop: number, seen: Set<string>): Promise<{ tasks: Task[]; people: string[] }> {
  if (!personIds.length) return { tasks: [], people: [] };
  const db = sql();
  const tasks: Task[] = [];
  // The four reads run side by side.
  const [pages, mates, co, evs] = await Promise.all([db`select distinct source_url from edges where (src_id = any(${personIds}::uuid[]) or dst_id = any(${personIds}::uuid[])) and not hidden and source_url like 'http%' limit 400`,
  db`select other, count(*)::int ties from (
      select dst_id as other from edges where kind = 'teammate' and not hidden and src_id = any(${personIds}::uuid[])
      union all select src_id from edges where kind = 'teammate' and not hidden and dst_id = any(${personIds}::uuid[])) x
    join people p on p.id = x.other where not p.hidden group by other order by ties desc limit 300`,
  db`select x.src_id as other, count(distinct x.dst_id)::int as shared from edges me join edges x on x.dst_id = me.dst_id and x.dst_kind = 'event'
      join people p on p.id = x.src_id
    where me.src_id = any(${personIds}::uuid[]) and me.dst_kind = 'event' and not me.hidden and not x.hidden and not p.hidden
      and x.src_id <> all(${personIds}::uuid[]) and x.evidence <> all(${["You added this event", "You're here now"]}::text[])
    group by 1 order by 2 desc limit 400`,
  db`select distinct ev.url from edges e join events ev on ev.id = e.dst_id where e.src_id = any(${personIds}::uuid[]) and e.dst_kind = 'event' and not e.hidden and ev.merged_into is null and ev.url like 'http%' limit 60`]);

  for (const r of pages) tasks.push(...pageTasks((r.source_url as string).replace(/#.*$/, ''), hop));
  const people: string[] = mates.map((m) => m.other as string).filter((id) => !seen.has(id));
  // The people they built with (the people the viewer knows, one hop out): their profiles and their own public sources.
  for (const m of mates) if (!seen.has(m.other as string)) tasks.push(...personTasks(m.other as string, hop + 1, m.ties as number), sourcesTask(m.other as string, hop + 1, m.ties as number));
  // Then the people they shared events with (most shared events first): the session's wider world.
  for (const c of co) if (!seen.has(c.other as string) && !people.includes(c.other as string)) { people.push(c.other as string); tasks.push(...personTasks(c.other as string, hop + 1, 0), sourcesTask(c.other as string, hop + 1, 0)); }
  for (const e of evs) tasks.push(...pageTasks(e.url as string, hop + 1));
  return { tasks, people };
}

export interface RunStats { tasks: number; failed: number; tokens: number; ties: number; roles: number; toolCalls?: number; pages?: number; searches?: number; scrapes?: number; endedBy: string;
  /** The run's live counters at its end (model calls, tool calls by kind, steps, pages read, findings). */
  counters?: MeterSnapshot }

/**
 * Runs a swarm: `width` lanes pull from the frontier until the deadline or until it is empty at the widest hop.
 * At the deadline in-flight calls finish and nothing new starts. Each lane's work is recorded as agent_runs rows (slot 1..width).
 */
/** What a live run reports about its width: real numbers from the limiter, never the nominal maximum. */
export interface RunWidth { maxWidth: number; width: number; inUse: number; peak: number; limiterWidth: number; inflightAll: number; clampedFor: string | null; at: string;
  /** Why the limiter last narrowed (e.g. 'p95 24.1 s over 20 s', 'HTTP 429', 'timed out'), with when. */
  lastTrouble?: string | null;
  /** Hub refusals and timeouts this process has seen, by kind (e.g. { '429': 2, '503': 1 }); the ceiling; calls another process holds. */
  errors?: Record<string, number>; ceiling?: number; external?: number;
  /** This run's counters so far (real, cumulative): model calls, tool calls by kind, steps, pages read, findings, calls/s over 10 s. */
  counters?: MeterSnapshot;
  /** The model id exactly as the endpoint reports it in its responses; tokens of this run's finished agents. */
  model: string; gpuLabel: string; tokens: number }

export async function runSwarm(o: { runId: string; sessionId: string | null; personId: string; lane: Lane; seconds: number; width: number; spend?: SpendGuard; log?: (s: string) => void; onWidth?: (w: RunWidth) => void }): Promise<RunStats & { peak?: number }> {
  const f = new Frontier();
  const spend = o.spend ?? new SpendGuard(LIVE_CAPS);
  // Personal sources: at most SOURCE_CREDITS Firecrawl credits per run (a child of the run's own guard).
  const sourcesSpend = new SpendGuard(SOURCE_CAPS, spend);
  const bright = new BrightBudget();
  const meter = new RunMeter();
  const claims = new Map<string, Promise<Page | null>>();
  const deadline = Date.now() + o.seconds * 1000;
  const seen = new Set<string>([o.personId]);
  // Rings: the person, then the people around them, then the people around those... Each ring is read in chunks of RING_CHUNK people
  // (a big ring in one query stalls every lane), and the next chunk is loaded while lanes still have work (below LOW_WATER queued tasks).
  let ring: string[] = [o.personId], nextRing: string[] = [];
  let hop = 0;
  // A live run never runs dry while time is left: the session build keeps adding the person's links and ties (re-read every few seconds),
  // and past the last ring it goes on to the event's people (HackAI Toronto attendees and hosts) and their rings.
  let lastRefresh = 0, eventRing = false;
  const eventSet = new Set<string>();
  const more = () => ring.length > 0 || (nextRing.length > 0 && hop < MAX_HOP) || (live && Date.now() < deadline - 3000);
  // Lanes start on the person's own tasks at once; their neighbourhood (pages, teammates, events) is loaded behind them.
  const t0 = Date.now(), trace = (m: string) => { if (process.env.SWARM_TRACE) console.log(`[swarm +${Date.now() - t0}ms] ${m}`); };
  const live = o.lane !== 'batch';
  await pushAll(f, [sourcesTask(o.personId, 0, 99), ...personTasks(o.personId, 0, 99)], live);
  trace(`hop 0 queued: ${f.size}`);
  const stats: RunStats = { tasks: 0, failed: 0, tokens: 0, ties: 0, roles: 0, endedBy: 'deadline' };
  let down = false, busy = 0, widening: Promise<void> | null = null;
  const lowWater = Math.max(16, o.width);
  const widen = () => widening ??= (async () => {
    while (f.size < lowWater && Date.now() < deadline) {
      if (!ring.length) {
        if (!nextRing.length || hop >= MAX_HOP) {
          if (!live) break;
          if (!eventRing) {
            eventRing = true;
            const evPeople = await eventPeople(seen);
            trace(`rings done: ${evPeople.length} event people next`);
            for (const p of evPeople) eventSet.add(p);
            if (evPeople.length) { nextRing = evPeople; hop = 0; continue; }
          }
          // The person's own neighbourhood again (new links and ties from the session build), at most every 5 s.
          if (Date.now() - lastRefresh < 5000) break;
          lastRefresh = Date.now();
          const again = await around([o.personId], 0, seen);
          await pushAll(f, [sourcesTask(o.personId, 0, 99), ...personTasks(o.personId, 0, 99), ...again.tasks], true);
          for (const p of again.people) { seen.add(p); nextRing.push(p); }
          if (again.people.length) hop = 0;
          trace(`refresh: ${again.tasks.length} tasks, ${again.people.length} new people, ${f.size} queued`);
          break;
        }
        ring = nextRing; nextRing = []; hop++;
      }
      const chunk = ring.splice(0, RING_CHUNK);
      // The event's people (and the people around them) are read apart from the viewer's own, and their tasks are marked ring 'event'.
      for (const part of [chunk.filter((p) => !eventSet.has(p)), chunk.filter((p) => eventSet.has(p))]) {
        if (!part.length) continue;
        const ev = eventSet.has(part[0]);
        const next = await around(part, hop, seen);
        for (const p of next.people) { seen.add(p); nextRing.push(p); if (ev) eventSet.add(p); }
        if (ev) for (const t of next.tasks) t.ring = 'event';
        await pushAll(f, next.tasks, o.lane !== 'batch');
      }
      trace(`ring ${hop} chunk of ${chunk.length}: ${f.size} queued`);
    }
  })().catch(() => undefined).finally(() => { widening = null; });
  // Started now, not when the frontier runs dry: a person whose world earlier runs already covered starts on the next ring out.
  void widen();
  if (o.lane !== 'batch') gpu.live(1);
  let peak = 0;
  const lanesNow = () => Math.min(o.width, Math.round(LANE_FACTOR * (o.lane === 'batch' ? gpu.width : gpu.runWidth(o.width))));
  const report = () => o.onWidth?.({ maxWidth: o.width, width: lanesNow(), inUse: busy, peak, limiterWidth: gpu.width,
    inflightAll: gpu.inflight, clampedFor: gpu.clampedFor, lastTrouble: gpu.lastTroubleReason, errors: { ...gpu.errors }, ceiling: gpu.ceiling, external: gpu.external, counters: meter.snapshot(), at: new Date().toISOString(), model: gpuStats.model ?? gpuModel(), gpuLabel: gpuLabel(), tokens: stats.tokens });
  const ticker = setInterval(report, 2000);
  report();
  try {
    await Promise.all(Array.from({ length: o.width }, async (_, i) => {
      const slot = i + 1;
      while (!down && Date.now() < deadline) {
        // Fair share and the fallback ladder: lanes above the current width wait.
        if (slot > lanesNow()) { await sleep(250); continue; }
        const t = f.pop();
        // Keep a backlog: load the next chunk of the ring while lanes still have work.
        if (f.size < lowWater && more() && !widening) void widen();
        if (!t) {
          if (more() || widening) { await (widening ?? widen()); if (!f.size) await sleep(150); continue; }
          // Nothing left anywhere: wait only while other lanes may still hand on follow-ups.
          if (busy === 0) break;
          await sleep(150); continue;
        }
        busy++; if (busy > peak) peak = busy;
        if (busy === 1 || busy === 8 || busy === 32) trace(`${busy} lanes busy (${t.role} ${t.target.slice(0, 40)})`);
        try {
          const r = await runTask(t, { runId: o.runId, sessionId: o.sessionId, slot, lane: o.lane, spend, sourcesSpend, bright, claims, deadline, meter });
          stats.tasks++; stats.tokens += r.tokens;
          stats.ties += Number(r.found.ties ?? 0); stats.roles += Number(r.found.roles ?? 0);
          stats.toolCalls = (stats.toolCalls ?? 0) + Number(r.found.toolCalls ?? 0); stats.pages = (stats.pages ?? 0) + Number(r.found.pages ?? 0);
          const ups = r.followUps.filter((u) => u.hop <= MAX_HOP);
          if (t.ring) for (const u of ups) u.ring = t.ring;
          if (ups.length) await pushAll(f, ups, o.lane !== 'batch');
        } catch (e) {
          stats.failed++;
          if (e instanceof GpuDown) { down = true; stats.endedBy = 'endpoint unreachable'; }
        } finally { busy--; }
      }
    }));
  } finally {
    clearInterval(ticker);
    if (o.lane !== 'batch') gpu.live(-1);
    await flushAgentWrites();
  }
  if (!down && Date.now() < deadline) stats.endedBy = 'frontier empty';
  stats.searches = spend.searches; stats.scrapes = spend.scrapes; stats.counters = meter.snapshot();
  report();
  return { ...stats, peak };
}

// ---------------------------------------------------------------- live runs (one per picked session)

/** Claims the live run for a session (one per session, ever; a jobs row swarm_run:<session>) and runs it. Null when another process took it. */
export async function startLiveRun(sessionId: string, personId: string, log = console.log): Promise<RunStats | null> {
  if (!gpuConfigured()) return null;
  const db = sql();
  const base = { sessionId, personId, seconds: SWARM_SECONDS, maxWidth: SWARM_WIDTH };
  const [run] = await db`insert into jobs (kind, dedupe_key, payload, status, locked_at) values ('swarm_run', ${'swarm_run:' + sessionId}, ${db.json(base as never)}, 'running', now())
    on conflict (dedupe_key) do nothing returning id`;
  if (!run) return null;
  // The run's real width (lanes the limiter allows now, lanes busy, the peak) is written to its row every 2 s for GET /swarm.
  let writing = false;
  const onWidth = (w: RunWidth) => {
    if (writing) return; writing = true;
    db`update jobs set payload = ${db.json({ ...base, width: w } as never)}, locked_at = now() where id = ${run.id}`.catch(() => null).finally(() => { writing = false; });
  };
  const stats = await runSwarm({ runId: run.id as string, sessionId, personId, lane: 'live', seconds: SWARM_SECONDS, width: SWARM_WIDTH, onWidth }).catch((e) => { log('swarm run failed', String(e)); return null; });
  await db`update jobs set status = 'done', finished_at = now(), result = ${db.json({ nodes: [], next: [], summary: '', data: stats } as never)} where id = ${run.id}`;
  return stats;
}

/** Sessions picked in the last few minutes that have no live run yet (real users first, oldest first). */
export async function sessionsNeedingRun(): Promise<{ id: string; person_id: string }[]> {
  return sql()<{ id: string; person_id: string }[]>`select s.id, s.person_id from sessions s
    where s.person_id is not null and s.status <> 'prewarm' and s.created_at > now() - interval '5 minutes'
      and not exists (select 1 from jobs j where j.dedupe_key = 'swarm_run:' || s.id::text)
    order by s.test, s.created_at limit 8`;
}

// ---------------------------------------------------------------- the overnight batch (seed sets, then the whole corpus)

/** Next batch of work: the given seed people first (their pages and person agents), then stored pages no agent read, then people. */
export async function nextBatchTasks(limit: number, seeds: string[]): Promise<Task[]> {
  const db = sql();
  if (seeds.length) {
    const ids = seeds.splice(0, Math.ceil(limit / 6));
    const tasks = ids.flatMap((id) => personTasks(id, 0));
    const pages = await db`select distinct source_url from edges where (src_id = any(${ids}::uuid[]) or dst_id = any(${ids}::uuid[])) and not hidden and source_url like 'http%'`;
    for (const r of pages) tasks.push(...pageTasks((r.source_url as string).replace(/#.*$/, ''), 0));
    return tasks;
  }
  const pages = await db`select s.url from sources s where length(coalesce(s.markdown, '')) > 300
      and (s.url like 'https://devpost.com/software/%' or s.url ~ '^https://[a-z0-9-]+\\.devpost\\.com/?$' or s.url like 'https://luma.com/%' or s.url like 'https://lu.ma/%')
      and not exists (select 1 from jobs j where j.dedupe_key in ('agent_relationship:' || s.url, 'agent_event:' || s.url) and j.status = 'done')
    order by (s.url like 'https://devpost.com/software/%') desc, s.fetched_at desc limit ${limit}`;
  if (pages.length) return pages.flatMap((r) => pageTasks(r.url as string, 0));
  const people = await db`select p.id from people p where not p.hidden and (p.devpost is not null or p.github is not null)
      and not exists (select 1 from jobs j where j.dedupe_key = 'agent_profile:person:' || p.id::text and j.status = 'done')
    order by p.confidence desc limit ${Math.ceil(limit / 3)}`;
  return people.flatMap((p) => personTasks(p.id as string, 0));
}

/** The batch: lanes take whatever live runs leave (the limiter gives batch a slot only when no live run is going). */
export async function runBatch(runId: string, width: number, seeds: string[], shouldStop: () => Promise<boolean>, log = console.log, spend = new SpendGuard({ searches: 2000, scrapes: 20_000, exaUsd: 10 })): Promise<RunStats> {
  const f = new Frontier();
  const claims = new Map<string, Promise<Page | null>>();
  const stats: RunStats = { tasks: 0, failed: 0, tokens: 0, ties: 0, roles: 0, endedBy: 'done' };
  let refilling: Promise<void> | null = null, exhausted = false, stop = false, down = false;
  const refill = () => refilling ??= (async () => {
    const tasks = await nextBatchTasks(width * 4, seeds);
    if (!tasks.length) { exhausted = true; return; }
    await pushAll(f, tasks);
  })().catch((e) => log('batch refill failed', String(e))).finally(() => { refilling = null; });
  const stopper = setInterval(async () => { try { if (await shouldStop()) stop = true; } catch { /* keep going */ } }, 5000);
  try {
    await Promise.all(Array.from({ length: width }, async (_, i) => {
      const slot = i + 1;
      while (!stop && !down) {
        if (slot > gpu.width) { await sleep(500); continue; }
        if (f.size < width) void refill();
        const t = f.pop();
        if (!t) { if (exhausted && !refilling) break; await (refilling ?? sleep(300)); continue; }
        try {
          const r = await runTask(t, { runId, sessionId: null, slot, lane: 'batch', spend, claims, deadline: Date.now() + 90_000 });
          if (claims.size > 20_000) claims.clear();
          stats.tasks++; stats.tokens += r.tokens; stats.ties += Number(r.found.ties ?? 0); stats.roles += Number(r.found.roles ?? 0);
          // The batch reads one hop past the seeds (people and pages the agents found), never further.
          const ups = r.followUps.filter((u) => u.hop <= 1);
          if (ups.length) await pushAll(f, ups);
        } catch (e) {
          stats.failed++;
          if (e instanceof GpuDown) { down = true; stats.endedBy = 'endpoint unreachable'; }
        }
      }
    }));
  } finally { clearInterval(stopper); await flushAgentWrites(); }
  if (stop) stats.endedBy = 'stopped';
  return stats;
}

// ---------------------------------------------------------------- chat questions (ask_swarm)

/** Candidate pages for a question: full-text over the session's world first, then over everything stored. */
export async function pagesForQuestion(question: string, sessionId: string | null, max = 64): Promise<StoredPage[]> {
  const db = sql();
  const q = question.replace(/[^\p{L}\p{N}\s'-]/gu, ' ').trim();
  if (!q) return [];
  const local = sessionId ? await db<StoredPage[]>`
    with urls as (select distinct e.source_url as u from session_items i join edges e on e.src_id = i.node_id or e.dst_id = i.node_id where i.session_id = ${sessionId} and not e.hidden)
    select s.url, coalesce(s.title, '') as title, left(coalesce(s.markdown, ''), 8000) as markdown from sources s join urls on urls.u = s.url
    where s.search @@ websearch_to_tsquery('english', ${q}) order by ts_rank(s.search, websearch_to_tsquery('english', ${q})) desc limit ${max}` : [];
  if (local.length >= max) return local;
  const have = new Set(local.map((p) => p.url));
  const global = await db<StoredPage[]>`select url, coalesce(title, '') as title, left(coalesce(markdown, ''), 8000) as markdown from sources
    where search @@ plainto_tsquery('english', ${q}) order by ts_rank(search, plainto_tsquery('english', ${q})) desc limit ${max}`;
  return [...local, ...global.filter((p) => !have.has(p.url))].slice(0, max);
}

/** Answers one chat question on the GPU host (the swarm_ask job handler). */
export async function answerAsk(askId: string, sessionId: string | null, question: string, width = 64, ms = 4000): Promise<{ findings: SwarmFinding[]; agents: number; tokens: number }> {
  const pages = (await pagesForQuestion(question, sessionId, width)).slice(0, Math.min(width, gpu.runWidth(width)));
  return pages.length ? answerOverPages(question, pages, { runId: askId, sessionId, slot: null, lane: 'answer' }, ms) : { findings: [], agents: 0, tokens: 0 };
}

/**
 * Web side of ask_swarm: the question becomes a swarm_ask job (no session link, so it never touches ready) that the worker on the GPU host
 * claims ahead of deeper work; this waits for its result within the time box plus a little.
 */
export async function askSwarm(question: string, sessionId: string | null, waitMs = 6500): Promise<{ findings: SwarmFinding[]; agents: number; tokens: number } | null> {
  const db = sql();
  const askId = randomUUID();
  const [a] = await db`insert into jobs (kind, dedupe_key, payload) values ('swarm_ask', ${'swarm_ask:' + askId}, ${db.json({ askId, sessionId, question: question.slice(0, 400) } as never)}) returning id`;
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    await sleep(200);
    const [r] = await db`select status, result from jobs where id = ${a.id}`;
    if (r?.status === 'done') return (r.result?.data ?? null) as never;
    if (r?.status === 'dead') return null;
  }
  // Nobody answered in time (no GPU host running): withdraw the question so it is not answered later for nobody.
  await db`update jobs set status = 'done', finished_at = now(), result = ${db.json({ nodes: [], next: [], summary: '', data: null } as never)} where id = ${a.id} and status = 'pending'`;
  return null;
}

// ---------------------------------------------------------------- counters

const TOTALS = new Map<string, { at: number; p: Promise<AgentTotals>; value?: AgentTotals; refreshing?: boolean }>();
export type AgentTotals = Awaited<ReturnType<typeof loadTotals>>;
/** Global and per-session agent counters, straight from the database (real numbers only). Global ones are cached for 20 s. */
export function agentTotals(sessionId?: string): Promise<AgentTotals> {
  const k = sessionId ?? '*';
  const hit = TOTALS.get(k), age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < (sessionId ? 1500 : 20_000)) return hit.p;
  // Stale-while-revalidate: a value up to 10 s past its freshness (global: 2 min) is answered at once while one refresh runs.
  if (hit?.value && age < (sessionId ? 10_000 : 120_000)) {
    if (!hit.refreshing) {
      hit.refreshing = true;
      loadTotals(sessionId).then((v) => { if (TOTALS.get(k) === hit) TOTALS.set(k, { at: Date.now(), p: Promise.resolve(v), value: v }); }).catch(() => null).finally(() => { hit.refreshing = false; });
    }
    return Promise.resolve(hit.value);
  }
  const entry: { at: number; p: Promise<AgentTotals>; value?: AgentTotals } = { at: Date.now(), p: null as never };
  entry.p = loadTotals(sessionId).then((v) => { entry.value = v; return v; }, (e) => { if (TOTALS.get(k) === entry) TOTALS.delete(k); throw e; });
  const p = entry.p;
  TOTALS.set(k, entry);
  if (TOTALS.size > 300) TOTALS.delete(TOTALS.keys().next().value!);
  return p;
}
async function loadTotals(sessionId?: string) {
  const db = sql();
  const sid = sessionId ?? null;
  // One round trip: the four reads run side by side.
  const [[r], byRole, facts, [rev]] = await Promise.all([db`select count(*) filter (where j.status = 'done')::int as runs, count(*) filter (where j.status = 'running')::int as running,
      count(*) filter (where j.status = 'dead')::int as failed,
      count(distinct j.result->'data'->>'url') filter (where j.status = 'done' and j.kind <> 'agent_verifier')::int as pages,
      coalesce(sum(coalesce((j.result->'data'->>'promptTokens')::bigint, 0) + coalesce((j.result->'data'->>'completionTokens')::bigint, 0)), 0)::bigint as tokens,
      count(*) filter (where j.kind = 'agent_verifier' and j.status = 'done')::int as checked,
      count(*) filter (where j.kind = 'agent_verifier' and j.result->'data'->'found'->>'supported' = '0')::int as rejected,
      -- Model calls: counted on each row since they were recorded; an older row with tokens counts as one call (a lower bound).
      coalesce(sum(coalesce((j.result->'data'->>'modelCalls')::bigint,
        case when coalesce((j.result->'data'->>'promptTokens')::bigint, 0) > 0 then 1 else 0 end)), 0)::bigint as model_calls,
      -- Tool calls: each tool agent's own count, plus one verify per verifier run.
      (coalesce(sum((j.result->'data'->'found'->>'toolCalls')::bigint) filter (where j.result->'data'->'found'->>'toolCalls' ~ '^[0-9]+$'), 0)
        + count(*) filter (where j.kind = 'agent_verifier'))::bigint as tool_calls
    from jobs j where j.kind like 'agent\\_%' and (${sid}::uuid is null or j.id in (select job_id from session_jobs where session_id = ${sid}::uuid))`,
  db`select substr(j.kind, 7) as role, count(*)::int n from jobs j where j.kind like 'agent\\_%' and j.status = 'done' and (${sid}::uuid is null or j.id in (select job_id from session_jobs where session_id = ${sid}::uuid)) group by 1`,
  db`select f->>'kind' as kind, count(*) filter (where (f->>'written')::boolean)::int as written
    from jobs j, jsonb_array_elements(case when jsonb_typeof(j.result->'data'->'facts') = 'array' then j.result->'data'->'facts' else '[]' end) f
    where j.kind like 'agent\\_%' and j.kind <> 'agent_verifier' and j.status = 'done' and (${sid}::uuid is null or j.id in (select job_id from session_jobs where session_id = ${sid}::uuid)) group by 1`,
  sessionId ? db`select coalesce(max(seq), 0)::bigint as v from agent_events where session_id = ${sessionId}` : Promise.resolve([null])]);
  const w = (k: string) => (facts.find((x) => x.kind === k)?.written as number) ?? 0;
  return {
    agentRuns: r.runs as number, running: r.running as number, failed: r.failed as number, pagesRead: r.pages as number, tokensOnTelus: Number(r.tokens),
    modelCalls: Number(r.model_calls), toolCalls: Number(r.tool_calls), steps: Number(r.model_calls) + Number(r.tool_calls),
    byRole: Object.fromEntries(byRole.map((x) => [x.role as string, x.n as number])) as Record<string, number>,
    tiesAdded: w('tie'), rolesAdded: w('role'), eventRolesAdded: w('event_person'), sponsorsAdded: w('sponsor'),
    verifierChecked: r.checked as number, verifierRejected: r.rejected as number,
    verifierRejectionRate: r.checked ? Math.round(((r.rejected as number) / (r.checked as number)) * 1000) / 1000 : null,
    revision: Number(rev ? rev.v : r.runs), ranOn: 'TELUS GPU', model: process.env.QWEN_MODEL ?? null,
  };
}
export { taskKey };

// ---------------------------------------------------------------- world counts (landing page)
let WORLD: { at: number; p: Promise<WorldCounts> } | null = null;
/** ties: person-to-person ties (teammate edges: built together, same team, co-founders, colleagues...); edges: every evidence-backed link of any kind
 * (attended, hosted, role at, works at, teammate), each with its source page. Hidden ones are not counted. */
export interface WorldCounts { people: number; projects: number; events: number; ties: number; edges: number; sourcePages: number; agentRuns: number; tokensOnTelus: number;
  /** All time: GPU chat completions (older rows without a count give one per row with tokens: a lower bound), tool calls, and their sum. */
  modelCalls: number; toolCalls: number; steps: number;
  /** Bright Data requests made in all, from the ledger (null until migration 0022 is applied). */
  brightDataRequests: number | null; at: string }
/** Real global counts for the landing page, cached 60 s per process. People are the ones an API would show (not hidden, confidence >= 0.6). */
export function worldCounts(): Promise<WorldCounts> {
  if (WORLD && Date.now() - WORLD.at < 60_000) return WORLD.p;
  const p = (async () => {
    const [r] = await sql()`select
      (select count(*)::int from people where not hidden and confidence >= 0.6) as people,
      (select count(*)::int from projects) as projects,
      (select count(*)::int from events where merged_into is null) as events,
      (select count(*)::int from edges where kind = 'teammate' and not hidden) as ties,
      (select count(*)::int from edges where not hidden) as edges,
      (select count(*)::int from sources) as pages`;
    const [a, bd] = await Promise.all([agentTotals(), brightRequestsAllTime()]);
    return { people: r.people as number, projects: r.projects as number, events: r.events as number, ties: r.ties as number, edges: r.edges as number, sourcePages: r.pages as number,
      agentRuns: a.agentRuns, tokensOnTelus: a.tokensOnTelus, modelCalls: a.modelCalls, toolCalls: a.toolCalls, steps: a.steps, brightDataRequests: bd, at: new Date().toISOString() };
  })();
  WORLD = { at: Date.now(), p };
  p.catch(() => { WORLD = null; });
  return p;
}

/** Seconds and lanes for the agents a person page asks for (GET /people/:id on someone no agent has read). */
export const PERSON_SECONDS = Number(process.env.PERSON_SWARM_SECONDS ?? 45);
export const PERSON_WIDTH = Number(process.env.PERSON_SWARM_WIDTH ?? 32);
/** The swarm_person job: the person's own agents (profile, company) and their pages' agents (relationship, company, event), events in that session. */
export async function runPersonAgents(sessionId: string | null, personId: string): Promise<RunStats | null> {
  if (!gpuConfigured()) return null;
  return runSwarm({ runId: randomUUID(), sessionId, personId, lane: 'live', seconds: PERSON_SECONDS, width: PERSON_WIDTH });
}
