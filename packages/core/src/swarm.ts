// The agent swarm behind one session, read from the real jobs table: every row is a real job. A job
// that had already finished before this session started is marked 'cached' (its results were served
// from storage, which is why a known name builds in seconds); nothing here is simulated.
import { sql } from './sql';
import { sessionReadiness } from './sessions';
import { gpuLabel } from './gpu';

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
  /** GPU agents only (docs/swarm.md): role, lane 1..128, goal, tool calls so far, model, where it ran, tokens from the response usage. */
  gpu?: { role: string; slot: number | null; goal: string | null; steps: { tool: string; arg: string; ms: number; bytes: number; ok: boolean; note?: string }[];
    model: string | null; ranOn: string | null; promptTokens: number; completionTokens: number; found: Record<string, unknown> };
}
export interface Swarm {
  agents: SwarmAgent[];
  totals: { agents: number; running: number; queued: number; done: number; cached: number; failed: number; people: number; events: number; projects: number; sources: number; pages: number };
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
    model: string | null; gpuLabel: string; tokensThisRun: number | null } | null;
}

const KIND: Record<string, string> = {
  resolve_candidates: 'identity search', devpost_profile: 'devpost profile', devpost_project: 'devpost project', devpost_hackathon: 'hackathon',
  github_profile: 'github profile', luma_event: 'luma registration', luma_profile: 'luma profile', web_page: 'web page', place_research: 'place research',
  linkedin_profile: 'linkedin', instagram_post: 'posts', event_posts: 'posts',
};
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
const LIVE = new Map<string, { at: number; p: Promise<Swarm> }>();
const TITLES = new Map<string, string>();

/** The swarm for one session. Polling-cheap: one lean query per call (no job results), shared by
 * callers within 300 ms; a settled swarm is kept for 5 s, but never while its live GPU run is still going (agents keep arriving after
 * ready, so an early small view must not freeze); results are read once per finished job. */
export function sessionSwarm(sessionId: string): Promise<Swarm> {
  const hit = LIVE.get(sessionId);
  if (hit && Date.now() - hit.at < 300) return hit.p;
  const p = loadSwarm(sessionId).then((s) => { if (s.settled && !s.run?.active) LIVE.set(sessionId, { at: Date.now() + 4_700, p }); return s; }, (e) => { LIVE.delete(sessionId); throw e; });
  LIVE.set(sessionId, { at: Date.now(), p });
  if (LIVE.size > 500) LIVE.delete(LIVE.keys().next().value!);
  return p;
}

async function loadSwarm(sessionId: string): Promise<Swarm> {
  const state = sessionReadiness(sessionId);
  const rows = await sql()<{ id: string; kind: string; status: string; depth: number; delivering: boolean; dedupe_key: string; payload: Record<string, unknown>; locked_at: Date | null; finished_at: Date | null; created_at: Date; session_at: Date }[]>`
    select j.id, j.kind, j.status, sj.depth, sj.delivering, j.dedupe_key, j.payload, j.locked_at, j.finished_at, j.created_at, s.created_at as session_at
    from session_jobs sj join jobs j on j.id = sj.job_id join sessions s on s.id = sj.session_id
    where sj.session_id = ${sessionId} order by sj.depth, j.created_at limit 4000`;
  const need = rows.filter((r) => r.status === 'done' && !FOUND.has(r.id)).map((r) => r.id);
  if (need.length) {
    const got = await sql()<{ id: string; url: string | null; people: string[]; events: string[]; next: string[]; data: Record<string, unknown> | null }[]>`
      select j.id, j.result->>'url' as url,
        case when j.kind like 'agent\\_%' then (j.result->'data') - 'facts' end as data,
        array(select n->>'id' from jsonb_array_elements(case when jsonb_typeof(j.result->'nodes') = 'array' then j.result->'nodes' else '[]' end) n where n->>'kind' = 'person') as people,
        array(select n->>'id' from jsonb_array_elements(case when jsonb_typeof(j.result->'nodes') = 'array' then j.result->'nodes' else '[]' end) n where n->>'kind' = 'event') as events,
        array(select (n->>'kind') || ':' || (n->>'key') from jsonb_array_elements(case when jsonb_typeof(j.result->'next') = 'array' then j.result->'next' else '[]' end) n) as next
      from jobs j where j.id = any(${need}::uuid[])`;
    for (const g of got) FOUND.set(g.id, { url: g.url, people: g.people ?? [], events: g.events ?? [], next: g.next ?? [], data: g.data });
    while (FOUND.size > 50_000) FOUND.delete(FOUND.keys().next().value!);
  }
  // Page titles from the stored pages (read once per url per process).
  const want = [...new Set(rows.map((r) => FOUND.get(r.id)?.url ?? (typeof r.payload?.url === 'string' ? (r.payload.url as string) : null)).filter((u): u is string => !!u && !TITLES.has(u)))];
  if (want.length) {
    const got = await sql()<{ url: string; title: string | null }[]>`select url, title from sources where url = any(${want}::text[])`;
    for (const u of want) TITLES.set(u, got.find((g) => g.url === u)?.title?.slice(0, 160) ?? '');
    while (TITLES.size > 50_000) TITLES.delete(TITLES.keys().next().value!);
  }
  const [runRow] = await sql()<{ status: string; payload: Record<string, unknown> | null; result: Record<string, unknown> | null; created_at: Date; locked_at: Date | null; finished_at: Date | null }[]>`
    select status, payload, result->'data' as result, created_at, locked_at, finished_at from jobs where dedupe_key = ${'swarm_run:' + sessionId}`;
  const st = await state;
  const sw = swarmOf(rows.map((r) => { const f = FOUND.get(r.id); return { ...r, url: f?.url ?? null, people: f?.people ?? null, events: f?.events ?? null, next: f?.next ?? null, data: f?.data ?? null }; }), st, new Map([...TITLES].filter(([, t]) => !!t)));
  return { ...sw, run: runOf(runRow ?? null) };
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
    limiterWidth: num(w.limiterWidth), clampedFor: (w.clampedFor as string | null) ?? null, replicas: banks, stats: r.status === 'done' ? (r.result ?? null) : null };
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
        model: (d.model as string | null) ?? null, ranOn: (d.ranOn as string | null) ?? null, promptTokens: Number(d.promptTokens ?? 0), completionTokens: Number(d.completionTokens ?? 0), found: (d.found as Record<string, unknown>) ?? {} } } : {}),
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
