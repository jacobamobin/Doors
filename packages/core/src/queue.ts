import type { NodeRef } from './types';

export type JobKind =
  | 'resolve_candidates' | 'devpost_profile' | 'devpost_project' | 'devpost_hackathon'
  | 'luma_event' | 'github_profile' | 'web_page' | 'place_research' | 'noop';

export interface JobSpec {
  kind: JobKind; key: string; payload: Record<string, unknown>;
  /** How much deeper than its parent this job sits (default 1). Gallery projects use 0 so a hackathon's attendees are reached. */
  depthStep?: number;
}
export interface JobResult {
  nodes: NodeRef[];
  next: JobSpec[];
  /** One line shown in the agent panel when the job finishes. */
  summary?: string;
  /** Free-form payload kept on the job row (e.g. the candidate list). */
  data?: unknown;
  url?: string;
}

export type JobStatus = 'pending' | 'running' | 'done' | 'dead';
export interface JobRow {
  id: string;
  kind: JobKind;
  /** The dedupe key, `kind:key`. */
  dedupeKey: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  attempts: number;
  /** Epoch ms of the last finish or death. */
  finishedAt: number | null;
  result: JobResult | null;
  error: string | null;
}
export interface SessionEvent { agent: string; status: 'running' | 'done' | 'failed'; message: string; url?: string | null }

export interface JobStore {
  find(dedupeKey: string): Promise<JobRow | null>;
  byId(jobId: string): Promise<JobRow | null>;
  /** Inserts a pending job. `created` is false when the key already existed (a race), and the existing row is returned. */
  insert(spec: JobSpec): Promise<{ job: JobRow; created: boolean }>;
  /** Links a session to a job. Returns false when it was already linked. */
  attach(sessionId: string, jobId: string, depth: number, delivering?: boolean): Promise<boolean>;
  /** Optional: a finished job's follow-ups have all been handed on for this session. */
  doneDelivering?(sessionId: string, jobId: string): Promise<void>;
  /** Optional fast path: the job for this key, whether this session already has it, and the session's job counts, in one round trip. */
  lookup?(dedupeKey: string, sessionId: string): Promise<{ job: JobRow | null; inSession: boolean; total: number; deep: number; hackathons?: number }>;
  /** Optional: attach a finished job to a session and write its nodes and event in one round trip. Returns false when already attached. */
  attachDelivered?(sessionId: string, jobId: string, depth: number, delivering: boolean, nodes: NodeRef[], event: SessionEvent | null): Promise<boolean>;
  sessionsOf(jobId: string): Promise<{ sessionId: string; depth: number }[]>;
  countForSession(sessionId: string): Promise<number>;
  countAtDepth(sessionId: string, depth: number): Promise<number>;
  addItems(sessionId: string, nodes: NodeRef[]): Promise<void>;
  addEvent(sessionId: string, e: SessionEvent): Promise<void>;
  /** Takes the oldest pending job and marks it running, or returns null. */
  claim(): Promise<JobRow | null>;
  finish(jobId: string, result: JobResult): Promise<void>;
  /** Records a failure; returns 'dead' when attempts reached `max`, else puts the job back to pending. */
  failJob(jobId: string, error: string, max: number): Promise<'retry' | 'dead'>;
  /** Puts a finished or dead job back to pending with attempts reset. */
  reset(jobId: string): Promise<void>;
  /** Running jobs locked longer than `olderThanMs` go back to pending (or dead at max attempts). */
  reapStale(olderThanMs: number, max: number): Promise<number>;
  /** Optional: called when a job the user added directly (depth 0 event page) is delivered to a session. */
  userAddedEvents?(sessionId: string, eventIds: string[]): Promise<void>;
}

export const MAX_DEPTH = 3;
export const MAX_JOBS_PER_SESSION = 200;
/** Depth-2 jobs are background enrichment: at most this many per session so the first graph appears quickly. */
export const MAX_DEEP_JOBS_PER_SESSION = 90;
/** Hackathon pages (organisers, judges) keep their own budget so teammates' profiles and projects cannot starve them. */
export const MAX_HACKATHON_JOBS_PER_SESSION = 30;
export const MAX_ATTEMPTS = 3;
export const REUSE_MS = 7 * 24 * 3600 * 1000;
export const DEAD_RETRY_MS = 3600 * 1000;

const SINGULAR: Record<string, string> = { people: 'person', projects: 'project', hackathons: 'hackathon', events: 'event', pages: 'page', matches: 'match', teammates: 'teammate', hosts: 'host', guests: 'guest', links: 'link', sources: 'source', results: 'result' };
/** "1 projects" -> "1 project" in any agent message (counts are written by many handlers). */
export const singularCounts = (msg: string) => msg.replace(/(^|[^\d.])1 (people|projects|hackathons|events|pages|matches|teammates|hosts|guests|links|sources|results)\b/g, (_, pre, w) => `${pre}1 ${SINGULAR[w]}`);

export const dedupeKeyOf = (s: JobSpec) => `${s.kind}:${s.key}`;

export type EnqueueOutcome = 'queued' | 'attached' | 'reused' | 'capped';

/** `nested` is true for follow-ups handed on by deliver(): their parent stays open until they are queued, so they need no delivering marker of their own. */
export async function enqueue(store: JobStore, sessionId: string, spec: JobSpec, depth: number, now = Date.now(), nested = false): Promise<EnqueueOutcome> {
  if (depth > MAX_DEPTH) return 'capped';
  const dk = dedupeKeyOf(spec);
  const look = store.lookup ? await store.lookup(dk, sessionId) : null;
  let job = look ? look.job : await store.find(dk);

  if (job && (look ? look.inSession : await sessionsHas(store, job.id, sessionId))) {
    return job.status === 'done' || job.status === 'dead' ? 'reused' : 'attached';
  }
  if ((look ? look.total : await store.countForSession(sessionId)) >= MAX_JOBS_PER_SESSION) return 'capped';
  if (spec.kind === 'devpost_hackathon') { if (look?.hackathons != null && look.hackathons >= MAX_HACKATHON_JOBS_PER_SESSION) return 'capped'; }
  else if (depth >= 2 && (look ? look.deep : await store.countAtDepth(sessionId, 2)) >= MAX_DEEP_JOBS_PER_SESSION) return 'capped';

  if (job?.status === 'dead' && now - (job.finishedAt ?? 0) < DEAD_RETRY_MS) return 'reused';
  let fresh = false;
  if (job && ((job.status === 'done' && now - (job.finishedAt ?? 0) >= REUSE_MS) || job.status === 'dead')) {
    await store.reset(job.id);
    job = { ...job, status: 'pending' };
    fresh = true;
  }
  if (!job) {
    const ins = await store.insert(spec);
    job = ins.job;
    fresh = ins.created;
  }
  const cachedNow = job.status === 'done';
  if (cachedNow) {
    const result = job.result ?? { nodes: [], next: [] };
    // The session counts as busy until every follow-up of this cached job has been queued (a nested job is covered by its parent).
    const marked = !nested;
    let pre = false;
    if (store.attachDelivered) {
      await store.attachDelivered(sessionId, job.id, depth, marked, result.nodes, eventOf(job, result));
      pre = true;
    } else await store.attach(sessionId, job.id, depth, marked);
    try { await deliver(store, sessionId, job, result, depth, true, pre); } finally { if (marked) await store.doneDelivering?.(sessionId, job.id); }
    return 'reused';
  }
  await store.attach(sessionId, job.id, depth, false);
  return fresh ? 'queued' : 'attached';
}

async function sessionsHas(store: JobStore, jobId: string, sessionId: string) {
  return (await store.sessionsOf(jobId)).some((s) => s.sessionId === sessionId);
}

function eventOf(job: JobRow, result: JobResult): SessionEvent | null {
  if (result.summary === '') return null;
  return { agent: job.kind, status: 'done', message: singularCounts(result.summary ?? `${job.kind} finished: ${result.nodes.length} found`), url: result.url ?? null };
}

/** Deep deliveries still running in the background (tests await them). */
const backgroundDeliveries = new Set<Promise<void>>();
export const settleDeliveries = async () => { while (backgroundDeliveries.size) await Promise.all([...backgroundDeliveries]); };

async function deliver(store: JobStore, sessionId: string, job: JobRow, result: JobResult, depth: number, cached: boolean, written = false) {
  if (!written) await store.addItems(sessionId, result.nodes);
  if (depth === 0 && (job.kind === 'luma_event' || job.kind === 'devpost_hackathon') && store.userAddedEvents)
    await store.userAddedEvents(sessionId, result.nodes.filter((n) => n.kind === 'event').map((n) => n.id));
  const ev = eventOf(job, result);
  if (ev && !written) await store.addEvent(sessionId, ev);
  // Cached jobs deliver their follow-ups right here, so run them side by side (the db limiter bounds the load).
  // A hackathon found on a deep project page is still worth reading (its organisers and judges), so it stays at the last depth.
  const kids = result.next.map((n) => ({ n, d: n.kind === 'devpost_hackathon' ? Math.min(MAX_DEPTH, depth + (n.depthStep ?? 1)) : depth + (n.depthStep ?? 1) }));
  if (!cached) { await Promise.all(kids.map((k) => enqueue(store, sessionId, k.n, k.d, undefined, true))); return; }
  // Depth 2 and below deliver one after another, so a deep cached chain never floods the shared database slots.
  if (depth >= 2) { for (const k of kids) await enqueue(store, sessionId, k.n, k.d, undefined, true); return; }
  // A cached chain can be hundreds of rows deep. Only depth 0-1 gates "ready", so the parent is released once those are in; the deeper
  // follow-ups carry their own delivering marker and keep arriving in the background ("settled" still waits for them).
  // Hackathon pages (organisers, judges: the doors) always arrive in the foreground.
  const front = (k: { n: JobSpec; d: number }) => k.d <= 1 || k.n.kind === 'devpost_hackathon';
  await Promise.all(kids.filter(front).map((k) => enqueue(store, sessionId, k.n, k.d, undefined, true)));
  const deep = kids.filter((k) => !front(k));
  if (deep.length) {
    // At most two deep chains per delivery run at a time.
    const lane = async (list: typeof deep) => { for (const k of list) await enqueue(store, sessionId, k.n, k.d, undefined, false); };
    const p = Promise.all([lane(deep.filter((_, i) => i % 2 === 0)), lane(deep.filter((_, i) => i % 2 === 1))]).then(() => undefined).catch((e) => console.error('deep delivery failed', sessionId, String(e).slice(0, 120))).finally(() => backgroundDeliveries.delete(p));
    backgroundDeliveries.add(p);
  }
}

export async function complete(store: JobStore, jobId: string, result: JobResult): Promise<void> {
  const sessions = await store.sessionsOf(jobId);
  const job = (await store.byId(jobId))!;
  // Children are queued before this job is marked done, so a session never looks drained while work is still being handed on.
  for (const s of sessions) await deliver(store, s.sessionId, job, result, s.depth, false);
  await store.finish(jobId, result);
}

export async function fail(store: JobStore, jobId: string, error: string): Promise<'retry' | 'dead'> {
  const out = await store.failJob(jobId, error, MAX_ATTEMPTS);
  if (out === 'dead') {
    const job = await store.byId(jobId);
    for (const s of await store.sessionsOf(jobId))
      await store.addEvent(s.sessionId, { agent: job?.kind ?? 'job', status: 'failed', message: `${job?.kind ?? 'job'} failed: ${error}`.slice(0, 300) });
  }
  return out;
}

export type Handler = (
  payload: Record<string, unknown>,
  ctx: { emit(agent: string, message: string, url?: string): Promise<void> },
) => Promise<JobResult>;

/** Claims and runs one job. Returns false when the queue is empty. */
export async function runOne(store: JobStore, handlers: Partial<Record<JobKind, Handler>>, timeoutMs = 120_000): Promise<boolean> {
  const job = await store.claim();
  if (!job) return false;
  await runJob(store, handlers, job, timeoutMs);
  return true;
}

/** Runs an already-claimed job: handler, then complete or fail. Never throws. */
export async function runJob(store: JobStore, handlers: Partial<Record<JobKind, Handler>>, job: JobRow, timeoutMs = 120_000): Promise<void> {
  const handler = handlers[job.kind];
  try {
    if (!handler) throw new Error(`no handler for ${job.kind}`);
    const ctx = {
      emit: async (agent: string, message: string, url?: string) => {
        for (const s of await store.sessionsOf(job.id)) await store.addEvent(s.sessionId, { agent, status: 'running', message: singularCounts(message), url: url ?? null });
      },
    };
    let timer: NodeJS.Timeout | undefined;
    const result = await Promise.race([
      handler(job.payload, ctx),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs); }),
    ]).finally(() => clearTimeout(timer));
    await complete(store, job.id, result);
  } catch (e) {
    await fail(store, job.id, e instanceof Error ? e.message : String(e));
  }
}

// ---------------------------------------------------------------- memory store (tests, local runs)

export class MemoryJobStore implements JobStore {
  jobs: JobRow[] = [];
  links: { sessionId: string; jobId: string; depth: number }[] = [];
  items = new Map<string, NodeRef[]>();
  events = new Map<string, SessionEvent[]>();
  private n = 0;

  itemsFor(sessionId: string): NodeRef[] { return this.items.get(sessionId) ?? []; }
  eventsFor(sessionId: string): SessionEvent[] { return this.events.get(sessionId) ?? []; }
  async byId(id: string) { return this.jobs.find((j) => j.id === id) ?? null; }

  async find(k: string) { return this.jobs.find((j) => j.dedupeKey === k) ?? null; }
  async insert(spec: JobSpec) {
    const existing = await this.find(dedupeKeyOf(spec));
    if (existing) return { job: existing, created: false };
    const job: JobRow = { id: `job${++this.n}`, kind: spec.kind, dedupeKey: dedupeKeyOf(spec), payload: spec.payload,
      status: 'pending', attempts: 0, finishedAt: null, result: null, error: null };
    this.jobs.push(job);
    return { job, created: true };
  }
  async attach(sessionId: string, jobId: string, depth: number) {
    if (this.links.some((l) => l.sessionId === sessionId && l.jobId === jobId)) return false;
    this.links.push({ sessionId, jobId, depth });
    return true;
  }
  async sessionsOf(jobId: string) { return this.links.filter((l) => l.jobId === jobId).map(({ sessionId, depth }) => ({ sessionId, depth })); }
  async countForSession(sessionId: string) { return this.links.filter((l) => l.sessionId === sessionId).length; }
  async countAtDepth(sessionId: string, depth: number) { return this.links.filter((l) => l.sessionId === sessionId && l.depth >= depth).length; }
  async addItems(sessionId: string, nodes: NodeRef[]) {
    const cur = this.items.get(sessionId) ?? [];
    for (const n of nodes) if (!cur.some((c) => c.kind === n.kind && c.id === n.id)) cur.push(n);
    this.items.set(sessionId, cur);
  }
  async addEvent(sessionId: string, e: SessionEvent) { this.events.set(sessionId, [...this.eventsFor(sessionId), e]); }
  async claim() {
    const j = this.jobs.find((x) => x.status === 'pending');
    if (!j) return null;
    j.status = 'running';
    return j;
  }
  async finish(jobId: string, result: JobResult) {
    const j = (await this.byId(jobId))!;
    j.status = 'done'; j.result = result; j.finishedAt = Date.now(); j.error = null;
  }
  async failJob(jobId: string, error: string, max: number) {
    const j = (await this.byId(jobId))!;
    j.attempts += 1; j.error = error;
    if (j.attempts >= max) { j.status = 'dead'; j.finishedAt = Date.now(); return 'dead' as const; }
    j.status = 'pending';
    return 'retry' as const;
  }
  async reset(jobId: string) {
    const j = (await this.byId(jobId))!;
    j.status = 'pending'; j.attempts = 0; j.result = null; j.finishedAt = null;
  }
  async reapStale() { return 0; }
}
