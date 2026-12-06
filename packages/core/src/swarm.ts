// The agent swarm behind one session, read from the real jobs table: every row is a real job. A job
// that had already finished before this session started is marked 'cached' (its results were served
// from storage, which is why a known name builds in seconds); nothing here is simulated.
import { sql } from './sql';
import { classifyLink } from './profiles';
import { sessionReadiness } from './sessions';
import { gpuLabel, gpuConfigured } from './gpu';
import { SWARM_SECONDS, SWARM_WIDTH } from './swarmrun';
import { emptyMeter, type MeterSnapshot } from './meter';

export type SwarmStatus = 'queued' | 'running' | 'done' | 'failed' | 'cached';
export interface SwarmAgent {
  id: string;
  kind: string;
  label: string;
  source: string | null;
  status: SwarmStatus;
  startedAt: string | null;
  finishedAt: string | null;
  /** Run time of the job (for a cached job, of the earlier run that stored it). */
  ms: number | null;
  found: { people: number; events: number; projects: number; links: number };
  parentId?: string;
  depth: number;
  /** Additive: the page this agent read (url, title) and whether it was read now or recalled from a stored copy. */
  url?: string | null;
  title?: string | null;
  recalled?: boolean;
  /** Additive: served straight from storage at pick, before this session has linked it: status 'cached', recalled, ms null. Two kinds, both real rows:
   * a job this person's earlier sessions finished (real job id; counted in totals like any cached job; replaced by this session's own row once
   * linked), or a stored page about the person (id 'stored:<url>', kind 'stored page', finishedAt = when it was stored; not a job, so not
   * counted in totals.agents; dropped once any row reads the same url). totals.stored counts both. */
  stored?: boolean;
  /** Additive, for source tiles: domain = host without www; site = devpost | github | linkedin | instagram | tiktok | x | youtube | luma | personal | web
   * (personal = the picked person's own site); shortTitle = the page title without the site's suffix, at most 60 characters. */
  domain?: string | null; site?: string | null; shortTitle?: string | null;
  /** GPU agents only (docs/swarm.md): role, lane 1..128, goal, tool calls so far, model, where it ran, tokens from the response usage. */
  gpu?: { role: string; slot: number | null; goal: string | null; steps: { tool: string; arg: string; ms: number; bytes: number; ok: boolean; note?: string }[];
    model: string | null; ranOn: string | null; promptTokens: number; completionTokens: number; found: Record<string, unknown>;
    /** 'own': the viewer's own world (their person and the rings around them); 'event': the event's people, read after the viewer's rings ran out.
     * Only 'own' lines should be shown as the viewer's work. */
    ring: 'own' | 'event' };
}
export interface Swarm {
  agents: SwarmAgent[];
  totals: { agents: number; running: number; queued: number; done: number; cached: number; failed: number; people: number; events: number; projects: number; sources: number; pages: number; stored?: number;
    /** Additive: rows per site (same keys as SwarmAgent.site), counting rows that have a page. */
    bySite?: Record<string, number>;
    /** Additive: profiles read per network (linkedin, instagram, x, tiktok): distinct people in this session (its people and the picked
     * person) with a successful profile read in brightdata_ledger. A network with none is absent. */
    profilesRead?: Record<string, number> };
  /**
   * Additive: the picked person's own profiles with their true status, viewer's first: devpost and github (their own profile pages),
   * then what their sources agent found. status: read (read in this run), recalled (a stored copy), blocked (sign-in wall, private,
   * timeout or budget: nothing stored), reading (their sources agent is running), not linked (no link to that network on their own pages).
   */
  profiles?: { platform: string; url: string | null; domain: string | null; status: 'read' | 'recalled' | 'blocked' | 'reading' | 'not linked' | 'not attached' | 'unread'; note: string | null }[];
  /** Same definitions as GET /status: ready = the person is picked and depth 0-1 jobs are done; settled = nothing left to run or deliver. */
  ready: boolean;
  settled: boolean;
  /**
   * Additive: this session's live GPU run (null before one starts). active while it runs; width = the real numbers the worker's limiter
   * reports every 2 s (lanes allowed now, lanes busy, peak), never the nominal maximum. replicas: GPUs behind the endpoint; Model Hub does not
   * say which one served a call, so no per-GPU split is given.
   */
  run?: { active: boolean; startedAt: string | null; finishedAt: string | null; seconds: number | null; maxWidth: number | null;
    width: number | null; inUse: number | null; peak: number | null; limiterWidth: number | null; clampedFor: string | null; replicas: number | null; stats: Record<string, unknown> | null;
    /** Landing-page names: slotsInUse = lanes running an agent now (= inUse), gpuCallsInFlight = model calls in flight in the worker,
     * endsAt = startedAt + seconds, gpuBanks = replicas (GPUs behind the endpoint). */
    slotsInUse: number | null; gpuCallsInFlight: number | null; endsAt: string | null; gpuBanks: number | null;
    /** model: id as the TELUS endpoint reports it; gpuLabel: SWARM_GPU_LABEL config; tokensThisRun: tokens of the run's finished agents. */
    model: string | null; gpuLabel: string; tokensThisRun: number | null;
    /** true before the worker has claimed the run (the first ~0.5-1 s after pick): maxWidth/seconds are the configured run size, width/inUse are null. */
    planned?: boolean;
    /** Why the GPU limiter last narrowed (reason, time, old -> new width), from the worker; null when it never did. */
    lastTrouble?: string | null;
    /** Hub refusals/timeouts seen by the worker (cumulative per process), the GPU ceiling, and calls the collector holds. */
    gpuErrors?: Record<string, number> | null; ceiling?: number | null; externalInflight?: number | null;
    /** This run's real, cumulative counters (zeros before the first agent call): GPU chat completions; tool calls by kind (verify = verifier
     * model calls on a saved finding); steps = modelCalls + all tool calls; distinct pages read; findings saved; of those, verified;
     * callsPerSecond = steps per second over the trailing 10 s (0 once the run is over). */
    modelCalls: number; toolCalls: RunCounters['toolCalls']; steps: number; pagesRead: number; findings: number; verified: number; callsPerSecond: number } | null;
}
type RunCounters = MeterSnapshot;
/** The run's counters, flattened onto run (zeros when the worker has not reported any). */
function countersOf(c: Partial<MeterSnapshot> | null | undefined, active: boolean): Pick<NonNullable<Swarm['run']>, 'modelCalls' | 'toolCalls' | 'steps' | 'pagesRead' | 'findings' | 'verified' | 'callsPerSecond'> {
  const z = emptyMeter();
  const t = { ...z.toolCalls, ...(c?.toolCalls ?? {}) };
  return { modelCalls: c?.modelCalls ?? 0, toolCalls: t, steps: c?.steps ?? 0, pagesRead: c?.pagesRead ?? 0, findings: c?.findings ?? 0, verified: c?.verified ?? 0, callsPerSecond: active ? (c?.callsPerSecond ?? 0) : 0 };
}

const KIND: Record<string, string> = {
  resolve_candidates: 'identity search', devpost_profile: 'devpost profile', devpost_project: 'devpost project', devpost_hackathon: 'hackathon',
  github_profile: 'github profile', luma_event: 'luma registration', luma_profile: 'luma profile', web_page: 'web page', place_research: 'place research',
  linkedin_profile: 'linkedin', instagram_post: 'posts', event_posts: 'posts',
};
const SITES: [RegExp, string][] = [[/(^|\.)devpost\.com$/, 'devpost'], [/^github\.com$|^api\.github\.com$|^gist\.github\.com$/, 'github'], [/(^|\.)linkedin\.com$/, 'linkedin'],
  [/(^|\.)instagram\.com$/, 'instagram'], [/(^|\.)tiktok\.com$/, 'tiktok'], [/^(x|twitter)\.com$/, 'x'], [/(^|\.)youtube\.com$|^youtu\.be$/, 'youtube'], [/^(lu\.ma|luma\.com)$/, 'luma']];
/** The site a page belongs to, for source tiles. `own` = the picked person's own site hosts. Pure. */
export function siteOf(url: string | null | undefined, own: Set<string> = new Set()): string | null {
  const h = hostOf(url);
  if (!h) return null;
  if (own.has(h)) return 'personal';
  return SITES.find(([re]) => re.test(h))?.[1] ?? 'web';
}
/** A page title without the site's own suffix ("Jane Doe | Devpost" -> "Jane Doe"), at most 60 characters. Pure. */
export function shortTitle(title: string | null | undefined, url?: string | null): string | null {
  let t = (title ?? '').replace(/\s+/g, ' ').trim();
  t = t.replace(/\s*[|·–—-]\s*(Devpost|GitHub|LinkedIn|Instagram|TikTok|X|Twitter|YouTube|Luma)\b.*$/i, '').replace(/^GitHub\s*-\s*/i, '').trim();
  if (!t && url) { try { const u = new URL(url); t = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() ?? u.hostname).replace(/[-_]+/g, ' '); } catch { /* none */ } }
  return t ? (t.length > 60 ? `${t.slice(0, 59)}…` : t) : null;
}
const hostOf = (u: string | null | undefined) => { try { return u ? new URL(u).hostname.replace(/^www\./, '') : null; } catch { return null; } };

/** A short human label from the job's own payload: "Reading Devpost: jacobamobin". */
export function swarmLabel(kind: string, p: Record<string, unknown>): string {
  const s = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : null);
  switch (kind) {
    case 'resolve_candidates': return `Searching for ${s('name') ?? 'you'}`;
    case 'devpost_profile': return `Reading Devpost: ${s('username') ?? 'profile'}`;
    case 'devpost_project': return `Reading project: ${s('slug') ?? 'project'}`;
    case 'devpost_hackathon': return `Reading hackathon: ${s('subdomain') ?? 'gallery'}`;
    case 'github_profile': return `Reading GitHub: ${s('login') ?? 'profile'}`;
    case 'luma_event': return `Reading Luma: ${(s('url') ?? '').replace(/^https?:\/\/(www\.)?/, '') || 'event'}`;
    case 'place_research': return 'Researching who runs a place';
    case 'web_page': return `Reading ${hostOf(s('url')) ?? 'a page'}`;
    default: return `${KIND[kind] ?? kind.replace(/_/g, ' ')}`.replace(/^./, (c) => c.toUpperCase());
  }
}

type Found = { url: string | null; people: string[]; events: string[]; next: string[]; data?: Record<string, unknown> | null };
// A finished job's result never changes, so what it found is read once per process and kept.
const FOUND = new Map<string, Found>();
const LIVE = new Map<string, { at: number; p: Promise<Swarm>; value?: Swarm; refreshing?: boolean }>();
const STORED = new Map<string, { at: number; p: Promise<StoredRow[]> }>();
const PRIOR = new Map<string, { at: number; p: Promise<JobRow[]> }>();
type JobRow = { id: string; kind: string; status: string; depth: number; delivering: boolean; dedupe_key: string; payload: Record<string, unknown>; locked_at: Date | null; finished_at: Date | null; created_at: Date; session_at: Date };
type StoredRow = { url: string; title: string | null; host: string | null; fetched_at: Date | null };
/** Drops the cached view of a session (pick calls this so the first poll after it is never a pre-pick view). */
export function swarmForget(sessionId: string) { LIVE.delete(sessionId); }
const TITLES = new Map<string, string>();

/** The swarm for one session. Polling-cheap: one lean query per call (no job results), shared by
 * callers within 300 ms; a settled swarm is kept for 5 s, but never while its live GPU run is still going (agents keep arriving after
 * ready, so an early small view must not freeze); results are read once per finished job. */
export function sessionSwarm(sessionId: string): Promise<Swarm> {
  const hit = LIVE.get(sessionId), now = Date.now();
  if (hit && now - hit.at < 300) return hit.p;
  // Stale-while-revalidate: a view up to 8 s old is answered at once while one refresh runs behind it, so a poll never waits on the
  // database during a build. Every row in it is still a real row; it is at most one refresh behind.
  if (hit?.value && now - hit.at < 8_000) {
    if (!hit.refreshing) {
      hit.refreshing = true;
      loadSwarm(sessionId).then((v) => { if (LIVE.get(sessionId) === hit) LIVE.set(sessionId, { at: v.settled && !v.run?.active ? Date.now() + 4_700 : Date.now(), p: Promise.resolve(v), value: v }); })
        .catch(() => null).finally(() => { hit.refreshing = false; });
    }
    return Promise.resolve(hit.value);
  }
  const entry: { at: number; p: Promise<Swarm>; value?: Swarm } = { at: now, p: null as never };
  entry.p = loadSwarm(sessionId).then((v) => { entry.value = v; if (v.settled && !v.run?.active) entry.at = Date.now() + 4_700; else entry.at = Date.now(); return v; },
    (e) => { if (LIVE.get(sessionId) === entry) LIVE.delete(sessionId); throw e; });
  LIVE.set(sessionId, entry);
  if (LIVE.size > 500) LIVE.delete(LIVE.keys().next().value!);
  return entry.p;
}

/**
 * Jobs this person's earlier sessions already finished (non-GPU, done before this session began): the chain this session is about to
 * recall, one level at a time, over the next 10-20 s. Served at pick so the launch shows them at once; each is a real stored job, marked
 * stored and recalled, and is replaced by this session's own row for the same job as soon as it is linked. One query, kept 20 s.
 */
function priorJobs(sessionId: string): Promise<JobRow[]> {
  const hit = PRIOR.get(sessionId);
  if (hit && Date.now() - hit.at < 20_000) return hit.p;
  const p = sql()<JobRow[]>`
    with me as (select person_id, created_at from sessions where id = ${sessionId} and person_id is not null),
    prev as (select s.id from sessions s, me where s.person_id = me.person_id and s.id <> ${sessionId} and s.created_at < me.created_at
      and exists (select 1 from session_jobs x where x.session_id = s.id) order by s.created_at desc limit 3)
    select distinct on (j.id) j.id, j.kind, j.status, sj.depth, false as delivering, j.dedupe_key, j.payload, j.locked_at, j.finished_at, j.created_at, me.created_at as session_at
    from prev join session_jobs sj on sj.session_id = prev.id join jobs j on j.id = sj.job_id cross join me
    where j.status = 'done' and j.kind not like 'agent\\_%' and j.kind not like 'swarm\\_%' and j.finished_at < me.created_at
    order by j.id, sj.depth limit 800`
    .then((r) => { if (!r.length) PRIOR.delete(sessionId); return r; }, () => { PRIOR.delete(sessionId); return [] as JobRow[]; });
  PRIOR.set(sessionId, { at: Date.now(), p });
  if (PRIOR.size > 500) PRIOR.delete(PRIOR.keys().next().value!);
  return p;
}

/** The picked person's stored pages (edges about them that cite a page we hold a copy of): one indexed query, kept 20 s per session. */
function storedPages(sessionId: string): Promise<StoredRow[]> {
  const hit = STORED.get(sessionId);
  if (hit && Date.now() - hit.at < 20_000) return hit.p;
  const p = sql()<StoredRow[]>`
    with me as (select person_id from sessions where id = ${sessionId} and person_id is not null),
    u as (select distinct regexp_replace(e.source_url, '#.*$', '') as url from edges e, me
      where not e.hidden and (e.src_id = me.person_id or (e.kind = 'teammate' and e.dst_id = me.person_id))
        and e.source_url like 'http%' and e.evidence <> 'You added this event' limit 400)
    select s.url, s.title, s.host, s.fetched_at from u join sources s on s.url = u.url order by s.fetched_at desc limit 300`
    .then((r) => { if (!r.length) STORED.delete(sessionId); return r; }, () => { STORED.delete(sessionId); return [] as StoredRow[]; });
  STORED.set(sessionId, { at: Date.now(), p });
  if (STORED.size > 500) STORED.delete(STORED.keys().next().value!);
  return p;
}

const PROFILES_READ = new Map<string, { at: number; p: Promise<Record<string, number>> }>();
/** Profiles read per network for this session's people and the picked person: one grouped count over the ledger's successful reads, kept 10 s. */
export function profilesRead(sessionId: string): Promise<Record<string, number>> {
  const hit = PROFILES_READ.get(sessionId);
  if (hit && Date.now() - hit.at < 10_000) return hit.p;
  const p = sql()<{ platform: string; n: number }[]>`
    with who as (select node_id as id from session_items where session_id = ${sessionId} and kind = 'person'
      union select person_id from sessions where id = ${sessionId} and person_id is not null)
    select b.platform, count(distinct b.person_id)::int as n from brightdata_ledger b join who on who.id = b.person_id
    where b.status = 'ok' and b.platform in ('linkedin', 'instagram', 'x', 'tiktok') group by b.platform`
    .then((rows) => Object.fromEntries(rows.filter((r) => r.n > 0).map((r) => [r.platform, r.n])), () => { PROFILES_READ.delete(sessionId); return {}; });
  PROFILES_READ.set(sessionId, { at: Date.now(), p });
  if (PROFILES_READ.size > 500) PROFILES_READ.delete(PROFILES_READ.keys().next().value!);
  return p;
}

async function loadSwarm(sessionId: string): Promise<Swarm> {
  const state = sessionReadiness(sessionId);
  const readQ = profilesRead(sessionId);
  const stored = storedPages(sessionId), prior = priorJobs(sessionId);
  const runQ = sql()<{ status: string; payload: Record<string, unknown> | null; result: Record<string, unknown> | null; created_at: Date; locked_at: Date | null; finished_at: Date | null }[]>`
    select status, payload, result->'data' as result, created_at, locked_at, finished_at from jobs where dedupe_key = ${'swarm_run:' + sessionId}`;
  // Before the worker claims the run: a picked session's configured run size, so the first response already has its real maxWidth.
  const profQ = sql()<{ devpost: string | null; github: string | null; site: string | null; status: string | null; profiles: unknown; links: unknown; social: unknown; dp: boolean; gh: boolean }[]>`
    select p.devpost, p.github, p.site, j.status, to_jsonb(p)->'social' as social, j.result->'data'->'profiles' as profiles,
      (select json_agg(json_build_object('platform', l.platform, 'url', l.url, 'stored', exists (select 1 from sources x where x.url = l.url and length(coalesce(x.markdown, '')) > 200))) from person_links l where l.person_id = p.id) as links,
      exists (select 1 from sources x where x.url = 'https://devpost.com/' || p.devpost) as dp,
      exists (select 1 from sources x where x.url in ('https://github.com/' || p.github, 'https://api.github.com/users/' || p.github)) as gh
    from sessions s join people p on p.id = s.person_id left join jobs j on j.dedupe_key = 'agent_sources:person:' || p.id::text
    where s.id = ${sessionId}`.catch(() => []);
  const pickedQ = sql()<{ picked: boolean }[]>`select person_id is not null and created_at > now() - interval '5 minutes' and status <> 'prewarm' as picked from sessions where id = ${sessionId}`;
  const rows = await sql()<{ id: string; kind: string; status: string; depth: number; delivering: boolean; dedupe_key: string; payload: Record<string, unknown>; locked_at: Date | null; finished_at: Date | null; created_at: Date; session_at: Date }[]>`
    select j.id, j.kind, j.status, sj.depth, sj.delivering, j.dedupe_key, j.payload, j.locked_at, j.finished_at, j.created_at, s.created_at as session_at
    from session_jobs sj join jobs j on j.id = sj.job_id join sessions s on s.id = sj.session_id
    where sj.session_id = ${sessionId} order by sj.depth, j.created_at limit 4000`;
  const linked = new Set(rows.map((r) => r.id));
  const priorRows = (await prior).filter((r) => !linked.has(r.id));
  const storedIds = new Set(priorRows.map((r) => r.id));
  rows.push(...priorRows);
  const need = rows.filter((r) => r.status === 'done' && !FOUND.has(r.id)).map((r) => r.id);
  // Titles for urls already known from payloads are read in the same round as the results (titles of result urls come with them).
  const want = [...new Set(rows.map((r) => (typeof r.payload?.url === 'string' ? (r.payload.url as string) : null)).filter((u): u is string => !!u && !TITLES.has(u)))];
  const [got, gotTitles] = await Promise.all([
    need.length ? sql()<{ id: string; url: string | null; title: string | null; people: string[]; events: string[]; next: string[]; data: Record<string, unknown> | null }[]>`
      select j.id, j.result->>'url' as url, (select title from sources where url = j.result->>'url') as title,
        case when j.kind like 'agent\\_%' then (j.result->'data') - 'facts' end as data,
        array(select n->>'id' from jsonb_array_elements(case when jsonb_typeof(j.result->'nodes') = 'array' then j.result->'nodes' else '[]' end) n where n->>'kind' = 'person') as people,
        array(select n->>'id' from jsonb_array_elements(case when jsonb_typeof(j.result->'nodes') = 'array' then j.result->'nodes' else '[]' end) n where n->>'kind' = 'event') as events,
        array(select (n->>'kind') || ':' || (n->>'key') from jsonb_array_elements(case when jsonb_typeof(j.result->'next') = 'array' then j.result->'next' else '[]' end) n) as next
      from jobs j where j.id = any(${need}::uuid[])` : Promise.resolve([]),
    want.length ? sql()<{ url: string; title: string | null }[]>`select url, title from sources where url = any(${want}::text[])` : Promise.resolve([]),
  ]);
  for (const g of got) { FOUND.set(g.id, { url: g.url, people: g.people ?? [], events: g.events ?? [], next: g.next ?? [], data: g.data }); if (g.url && !TITLES.has(g.url)) TITLES.set(g.url, g.title?.slice(0, 160) ?? ''); }
  while (FOUND.size > 50_000) FOUND.delete(FOUND.keys().next().value!);
  for (const u of want) TITLES.set(u, gotTitles.find((g) => g.url === u)?.title?.slice(0, 160) ?? '');
  while (TITLES.size > 50_000) TITLES.delete(TITLES.keys().next().value!);
  const [[runRow], [picked], st, storedRows, [prof]] = await Promise.all([runQ, pickedQ, state, stored, profQ]);
  const sw = swarmOf(rows.map((r) => { const f = FOUND.get(r.id); return { ...r, url: f?.url ?? null, people: f?.people ?? null, events: f?.events ?? null, next: f?.next ?? null, data: f?.data ?? null }; }), st, new Map([...TITLES].filter(([, t]) => !!t)));
  if (storedIds.size) for (const a of sw.agents) if (storedIds.has(a.id)) Object.assign(a, { stored: true, recalled: true, ms: null });
  const withStored = withStoredPages(sw, storedRows, storedIds.size);
  const run = runOf(runRow ?? null) ?? (picked?.picked && gpuConfigured() && process.env.SWARM_OFF !== '1' ? plannedRun() : null);
  const profiles = prof ? profilesOf(prof) : undefined;
  const out = withSites({ ...withStored, run, ...(profiles ? { profiles } : {}) });
  const read = await readQ;
  return Object.keys(read).length ? { ...out, totals: { ...out.totals, profilesRead: read } } : out;
}

/** The picked person's own profiles with their true status (see Swarm.profiles). Pure. */
export function profilesOf(p: { devpost: string | null; github: string | null; site?: string | null; status: string | null; profiles: unknown; links?: unknown; social?: unknown; dp: boolean; gh: boolean }): NonNullable<Swarm['profiles']> {
  type P = NonNullable<Swarm['profiles']>[number];
  const out: P[] = [];
  const mk = (platform: string, url: string | null, status: P['status'], note: string | null = null): P => ({ platform, url, domain: hostOf(url), status, note });
  out.push(p.devpost ? mk('devpost', `https://devpost.com/${p.devpost}`, p.dp ? 'recalled' : 'unread') : mk('devpost', null, 'not linked'));
  out.push(p.github ? mk('github', `https://github.com/${p.github}`, p.gh ? 'recalled' : 'unread') : mk('github', null, 'not linked'));
  const found = (Array.isArray(p.profiles) ? p.profiles : []) as { platform: string; url: string; status: P['status']; note?: string | null }[];
  const running = p.status === 'pending' || p.status === 'running';
  // Only profiles tied to them: a same-name search hit ('not attached', or anything not in person_links) is not theirs and is not listed.
  const tied = p.links === undefined ? null : new Set(((Array.isArray(p.links) ? p.links : []) as { url: string }[]).map((l) => l.url));
  for (const f of found) {
    if (f.platform === 'github' || f.platform === 'devpost' || f.status === 'not attached') continue;
    if (tied && !tied.has(f.url)) continue;
    if (f.platform === 'linkedin' && !classifyLink(f.url)) continue;
    out.push(mk(f.platform === 'site' ? 'personal' : f.platform, f.url, f.status, f.note ?? null));
  }
  // Links on their own pages that no sources run has annotated yet: recalled when a stored copy exists, else unread.
  const links = (Array.isArray(p.links) ? p.links : []) as { platform: string; url: string; stored: boolean }[];
  for (const l of links) {
    const platform = l.platform === 'site' ? 'personal' : l.platform;
    if (['github', 'devpost', 'other'].includes(platform) || out.some((x) => x.url === l.url)) continue;
    // A Bright Data read outside this run (the collector's backlog): blocked with its reason, or read.
    const so = ((p.social && typeof p.social === 'object' ? p.social : {}) as Record<string, { status?: string; reason?: string }>)[platform === 'twitter' ? 'x' : platform];
    if (so?.status === 'blocked' && !l.stored) { out.push(mk(platform, l.url, 'blocked', so.reason ?? null)); continue; }
    out.push(mk(platform, l.url, l.stored ? 'recalled' : 'unread'));
  }
  for (const pl of ['linkedin', 'instagram', 'tiktok']) if (!out.some((x) => x.platform === pl)) out.push(mk(pl, null, running ? 'reading' : p.status === 'done' ? 'not linked' : 'unread'));
  return out;
}

/** Adds domain, site and shortTitle to every row, and totals.bySite (pure). */
export function withSites(sw: Swarm): Swarm {
  const own = new Set((sw.profiles ?? []).filter((p) => p.platform === 'personal' && p.domain).map((p) => p.domain!));
  const bySite: Record<string, number> = {};
  const agents = sw.agents.map((a) => {
    const site = siteOf(a.url, own);
    if (site) bySite[site] = (bySite[site] ?? 0) + 1;
    return { ...a, domain: hostOf(a.url ?? null), site, shortTitle: shortTitle(a.title, a.url ?? null) };
  });
  return { ...sw, agents, totals: { ...sw.totals, bySite } };
}

/** The configured run before the worker claims it (nothing measured yet, so width/inUse/peak are null, not 0 and not invented). */
export function plannedRun(): NonNullable<Swarm['run']> {
  return { planned: true, active: false, startedAt: null, finishedAt: null, seconds: SWARM_SECONDS, maxWidth: SWARM_WIDTH, width: null, inUse: null, peak: null, limiterWidth: null,
    clampedFor: null, replicas: gpuReplicas(), stats: null, slotsInUse: null, gpuCallsInFlight: null, endsAt: null, gpuBanks: gpuReplicas(), model: process.env.QWEN_MODEL ?? null,
    gpuLabel: gpuLabel(), tokensThisRun: null, ...countersOf(null, false) };
}

/** Adds the picked person's stored pages as recalled rows (pure, for tests): only urls no job row in this session has read. */
export function withStoredPages(sw: Swarm, stored: { url: string; title: string | null; host: string | null; fetched_at: Date | string | null }[], storedJobs = 0): Swarm {
  const seen = new Set(sw.agents.map((a) => a.url).filter(Boolean) as string[]);
  const extra: SwarmAgent[] = [];
  for (const r of stored) {
    if (seen.has(r.url)) continue;
    seen.add(r.url);
    const host = r.host ?? hostOf(r.url);
    extra.push({ id: `stored:${r.url}`, kind: 'stored page', label: `Recalled: ${(r.title ?? '').trim().slice(0, 120) || host || 'a stored page'}`, source: host, status: 'cached',
      startedAt: null, finishedAt: r.fetched_at ? new Date(r.fetched_at).toISOString() : null, ms: null, found: { people: 0, events: 0, projects: 0, links: 0 }, depth: 0,
      url: r.url, title: r.title?.slice(0, 160) ?? null, recalled: true, stored: true });
  }
  return { ...sw, agents: [...sw.agents, ...extra], totals: { ...sw.totals, stored: storedJobs + extra.length } };
}

/** Model Hub's replica count for the resident model (GET /health), read at most once a minute. */
let replicas: { n: number | null; at: number } = { n: null, at: 0 };
function gpuReplicas(): number | null {
  const base = process.env.QWEN_BASE_URL;
  if (base && Date.now() - replicas.at > 60_000) {
    replicas.at = Date.now();
    fetch(`${base.replace(/\/$/, '').replace(/\/v1$/, '')}/health`, { headers: { authorization: `Bearer ${process.env.QWEN_API_KEY ?? 'local'}` }, signal: AbortSignal.timeout(2000) })
      .then((r) => r.json()).then((j: { replicas?: number }) => { if (Number(j?.replicas) > 0) replicas.n = Number(j.replicas); }).catch(() => null);
  }
  return replicas.n;
}

export function runOf(r: { status: string; payload: Record<string, unknown> | null; result: Record<string, unknown> | null; created_at?: Date | string | null; locked_at: Date | string | null; finished_at: Date | string | null } | null): Swarm['run'] {
  if (!r) return null;
  const p = r.payload ?? {}, w = (p.width && typeof p.width === 'object' ? p.width : {}) as Record<string, unknown>;
  // A run whose worker stopped writing for 30 s is over, whatever its row says.
  const fresh = r.locked_at != null && Date.now() - new Date(r.locked_at).getTime() < 30_000;
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  const active = r.status === 'running' && fresh;
  const startedAt = r.created_at ? new Date(r.created_at).toISOString() : null, seconds = num(p.seconds), banks = gpuReplicas();
  return { model: (w.model as string | null) ?? null, gpuLabel: (w.gpuLabel as string | undefined) ?? gpuLabel(), tokensThisRun: num(w.tokens) ?? num((r.result ?? {}).tokens),
    slotsInUse: active ? num(w.inUse) : 0, gpuCallsInFlight: active ? num(w.inflightAll) : 0,
    endsAt: startedAt && seconds ? new Date(Date.parse(startedAt) + seconds * 1000).toISOString() : null, gpuBanks: banks, active, startedAt: r.created_at ? new Date(r.created_at).toISOString() : null, finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
    seconds: num(p.seconds), maxWidth: num(p.maxWidth) ?? num(w.maxWidth), width: active ? num(w.width) : 0, inUse: active ? num(w.inUse) : 0, peak: num(w.peak) ?? num((r.result ?? {}).peak),
    limiterWidth: num(w.limiterWidth), clampedFor: (w.clampedFor as string | null) ?? null, lastTrouble: (w.lastTrouble as string | null) ?? null, gpuErrors: (w.errors as Record<string, number> | null) ?? null, ceiling: num(w.ceiling), externalInflight: num(w.external), replicas: banks, stats: r.status === 'done' ? (r.result ?? null) : null,
    ...countersOf(((r.result as { data?: { counters?: MeterSnapshot } } | null)?.data?.counters) ?? (w.counters as MeterSnapshot | undefined), active) };
}

/** Builds the swarm from job rows (pure, for tests). */
export function swarmOf(rows: { id: string; kind: string; status: string; depth: number; delivering?: boolean; dedupe_key: string; payload: Record<string, unknown>; locked_at: Date | string | null; finished_at: Date | string | null; created_at: Date | string; session_at: Date | string; url: string | null; people: string[] | null; events: string[] | null; next: string[] | null; data?: Record<string, unknown> | null; title?: string | null }[], state?: { ready: boolean; settled: boolean }, titles?: Map<string, string>): Swarm {
  const t = (d: Date | string | null) => (d == null ? null : new Date(d).getTime());
  // A parent is the job whose result linked this one, and only when it sits a level above it.
  const depthOf = new Map(rows.map((r) => [r.dedupe_key, r.depth]));
  const parentOf = new Map<string, string>();
  for (const r of rows) for (const k of r.next ?? []) if (!parentOf.has(k) && (depthOf.get(k) ?? -1) > r.depth) parentOf.set(k, r.id);
  const people = new Set<string>(), events = new Set<string>(), sources = new Set<string>(), pages = new Set<string>();
  let projects = 0, open = 0;
  const agents: SwarmAgent[] = rows.map((r) => {
    const fin = t(r.finished_at), lock = t(r.locked_at), sess = t(r.session_at)!;
    const status: SwarmStatus = r.status === 'pending' ? 'queued' : r.status === 'running' ? 'running' : r.status === 'dead' ? 'failed' : fin != null && fin < sess ? 'cached' : 'done';
    // GPU agents add to a world that is already built: they never hold ready or settled open.
    const gpuAgent = r.kind.startsWith('agent_');
    if (!gpuAgent && (r.status === 'pending' || r.status === 'running' || r.delivering)) open++;
    const next = r.next ?? [];
    const proj = r.kind === 'devpost_project' ? 1 : next.filter((k) => k.startsWith('devpost_project:')).length;
    for (const p of r.people ?? []) people.add(p);
    for (const e of r.events ?? []) events.add(e);
    const source = hostOf(r.url ?? (typeof r.payload.url === 'string' ? r.payload.url : null)) ?? (r.kind.startsWith('devpost') ? 'devpost.com' : r.kind.startsWith('github') ? 'github.com' : r.kind.startsWith('luma') ? 'luma.com' : null);
    if (source && status !== 'queued') sources.add(source);
    if (status === 'done' || status === 'cached') projects += r.kind === 'devpost_project' ? 1 : 0;
    const parentId = parentOf.get(r.dedupe_key);
    const url = r.url ?? (typeof r.payload.url === 'string' ? r.payload.url : null);
    if (url && (status === 'done' || status === 'cached') && r.kind !== 'agent_verifier') pages.add(url);
    const d = (r.data ?? {}) as Record<string, unknown>;
    const p = r.payload ?? {};
    const extra = {
      url, title: (typeof d.title === 'string' ? d.title : typeof p.title === 'string' ? p.title : null) ?? (url ? titles?.get(url) ?? null : null),
      // Recalled: served from a stored result (a cached job) or an agent that read only stored pages.
      recalled: status === 'cached' || (gpuAgent && d.recalled === true),
      ...(gpuAgent ? { gpu: { role: r.kind.slice(6), slot: (p.slot as number | null) ?? null, goal: (p.goal as string | null) ?? null, steps: (p.steps as never[]) ?? [],
        model: (d.model as string | null) ?? null, ranOn: (d.ranOn as string | null) ?? null, promptTokens: Number(d.promptTokens ?? 0), completionTokens: Number(d.completionTokens ?? 0), found: (d.found as Record<string, unknown>) ?? {},
        ring: p.ring === 'event' ? 'event' as const : 'own' as const } } : {}),
    };
    return { ...extra, id: r.id, kind: KIND[r.kind] ?? r.kind.replace(/_/g, ' '), label: swarmLabel(r.kind, r.payload ?? {}), source, status,
      startedAt: lock != null ? new Date(lock).toISOString() : null, finishedAt: fin != null ? new Date(fin).toISOString() : null,
      // A recalled (cached) row has no run time of its own in this session: no duration is shown for it.
      ms: status !== 'cached' && lock != null && fin != null && fin >= lock ? fin - lock : null,
      found: { people: (r.people ?? []).length, events: (r.events ?? []).length, projects: proj, links: next.length },
      depth: r.depth, ...(parentId && parentId !== r.id ? { parentId } : {}) };
  });
  const n = (s: SwarmStatus) => agents.filter((a) => a.status === s).length;
  return {
    agents,
    totals: { agents: agents.length, running: n('running'), queued: n('queued'), done: n('done'), cached: n('cached'), failed: n('failed'), people: people.size, events: events.size, projects, sources: sources.size, pages: pages.size },
    // The session's own readiness when known (a fresh session's lone finished name lookup is not "settled").
    ready: state ? state.ready : agents.length > 0 && open === 0,
    settled: state ? state.settled && open === 0 : agents.length > 0 && open === 0,
  };
}

/** What the companion can say about the swarm, from the same numbers. */
export function swarmLine(s: Swarm['totals']): string | null {
  if (!s.agents) return null;
  const parts = [`${s.people} ${s.people === 1 ? 'person' : 'people'}`, `${s.events} event${s.events === 1 ? '' : 's'}`, ...(s.projects ? [`${s.projects} project${s.projects === 1 ? '' : 's'}`] : [])];
  const found = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  const stored = s.cached ? s.cached === s.agents ? ', all from pages already read and stored' : `; ${s.cached} of those reads were already stored` : '';
  return `${s.agents} agent${s.agents === 1 ? '' : 's'} read ${s.sources} source${s.sources === 1 ? '' : 's'} and found ${found}${stored}.`;
}
