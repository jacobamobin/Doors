import { sql } from './sql';
import { addEdge } from './db';
import type { NodeRef } from './types';
import { dedupeKeyOf, type JobKind, type JobResult, type JobRow, type JobSpec, type JobStatus, type JobStore, type SessionEvent } from './queue';

type Row = {
  id: string; kind: string; dedupe_key: string; payload: Record<string, unknown>; status: string;
  attempts: number; finished_at: Date | null; result: JobResult | null; error: string | null;
};

const toJob = (r: Row): JobRow => ({
  id: r.id,
  kind: r.kind as JobKind,
  dedupeKey: r.dedupe_key,
  payload: r.payload ?? {},
  status: r.status as JobStatus,
  attempts: r.attempts,
  finishedAt: r.finished_at ? r.finished_at.getTime() : null,
  result: r.result,
  error: r.error,
});

export class PgJobStore implements JobStore {
  private get db() { return sql(); }

  async find(dedupeKey: string) {
    const rows = await this.db<Row[]>`select id, kind, dedupe_key, payload, status, attempts, finished_at, result, error from jobs where dedupe_key = ${dedupeKey}`;
    return rows[0] ? toJob(rows[0]) : null;
  }
  async lookup(dedupeKey: string, sessionId: string) {
    const rows = await this.db<(Row & { in_session: boolean; total: number; deep: number; hackathons: number })[]>`
      select j.id, j.kind, j.dedupe_key, j.payload, j.status, j.attempts, j.finished_at, j.result, j.error,
        exists (select 1 from session_jobs sj where sj.job_id = j.id and sj.session_id = ${sessionId}) as in_session,
        c.total, c.deep, c.hackathons
      from (select count(*)::int as total,
              (count(*) filter (where sj.depth >= 2 and x.kind <> 'devpost_hackathon'))::int as deep,
              (count(*) filter (where x.kind = 'devpost_hackathon'))::int as hackathons
            from session_jobs sj join jobs x on x.id = sj.job_id where sj.session_id = ${sessionId} and x.kind not like 'agent\\_%') c
      left join jobs j on j.dedupe_key = ${dedupeKey}`;
    const r = rows[0];
    return { job: r.id ? toJob(r) : null, inSession: !!r.in_session, total: r.total, deep: r.deep, hackathons: r.hackathons };
  }
  async attachDelivered(sessionId: string, jobId: string, depth: number, delivering: boolean, nodes: NodeRef[], event: SessionEvent | null) {
    const items = nodes.map((n) => ({ session_id: sessionId, kind: n.kind, node_id: n.id }));
    const rows = await this.db`
      with a as (insert into session_jobs (session_id, job_id, depth, delivering) values (${sessionId}, ${jobId}, ${depth}, ${delivering}) on conflict do nothing returning job_id),
      i as (insert into session_items (session_id, kind, node_id)
        select x.session_id::uuid, x.kind, x.node_id::uuid from jsonb_to_recordset(${this.db.json(items as never)}) as x(session_id text, kind text, node_id text)
        on conflict (session_id, kind, node_id) do nothing returning 1),
      e as (insert into agent_events (session_id, agent, status, message, url)
        select ${sessionId}::uuid, ${event?.agent ?? ''}, ${event?.status ?? 'done'}, ${event?.message ?? ''}, ${event?.url ?? null} where ${event != null} returning 1)
      select (select count(*) from a)::int as attached`;
    return (rows[0]?.attached as number) > 0;
  }
  async byId(jobId: string) {
    const rows = await this.db<Row[]>`select id, kind, dedupe_key, payload, status, attempts, finished_at, result, error from jobs where id = ${jobId}`;
    return rows[0] ? toJob(rows[0]) : null;
  }
  async insert(spec: JobSpec) {
    const dk = dedupeKeyOf(spec);
    const rows = await this.db<Row[]>`
      insert into jobs (kind, dedupe_key, payload) values (${spec.kind}, ${dk}, ${this.db.json(spec.payload as never)})
      on conflict (dedupe_key) do nothing
      returning id, kind, dedupe_key, payload, status, attempts, finished_at, result, error`;
    if (rows[0]) return { job: toJob(rows[0]), created: true };
    return { job: (await this.find(dk))!, created: false };
  }
  async attach(sessionId: string, jobId: string, depth: number, delivering = false) {
    const rows = await this.db`insert into session_jobs (session_id, job_id, depth, delivering) values (${sessionId}, ${jobId}, ${depth}, ${delivering})
      on conflict do nothing returning job_id`;
    return rows.length > 0;
  }
  async doneDelivering(sessionId: string, jobId: string) {
    await this.db`update session_jobs set delivering = false where session_id = ${sessionId} and job_id = ${jobId}`;
  }
  async sessionsOf(jobId: string) {
    const rows = await this.db<{ session_id: string; depth: number }[]>`select session_id, depth from session_jobs where job_id = ${jobId}`;
    return rows.map((r) => ({ sessionId: r.session_id, depth: r.depth }));
  }
  async countForSession(sessionId: string) {
    const [r] = await this.db<{ n: number }[]>`select count(*)::int as n from session_jobs sj join jobs x on x.id = sj.job_id where sj.session_id = ${sessionId} and x.kind not like 'agent\\_%'`;
    return r.n;
  }
  async countAtDepth(sessionId: string, depth: number) {
    const [r] = await this.db<{ n: number }[]>`select count(*)::int as n from session_jobs sj join jobs x on x.id = sj.job_id where sj.session_id = ${sessionId} and sj.depth >= ${depth} and x.kind not like 'agent\\_%'`;
    return r.n;
  }
  async addItems(sessionId: string, nodes: NodeRef[]) {
    if (!nodes.length) return;
    const rows = nodes.map((n) => ({ session_id: sessionId, kind: n.kind, node_id: n.id }));
    await this.db`insert into session_items ${this.db(rows)} on conflict (session_id, kind, node_id) do nothing`;
  }
  async addEvent(sessionId: string, e: SessionEvent) {
    await this.db`insert into agent_events (session_id, agent, status, message, url)
      values (${sessionId}, ${e.agent}, ${e.status}, ${e.message}, ${e.url ?? null})`;
  }
  async claim() {
    const rows = await this.db<Row[]>`
      update jobs set status = 'running', locked_at = now()
      where id = (select id from jobs where status = 'pending'
        -- Interactive sessions first: a prewarm session's jobs rank 10 levels lower, so a person signing in during the batch is never behind it.
        order by coalesce((select min(sj.depth + case when s.status = 'prewarm' then 10 else 0 end) from session_jobs sj join sessions s on s.id = sj.session_id where sj.job_id = jobs.id), 0), created_at
        for update skip locked limit 1)
      returning id, kind, dedupe_key, payload, status, attempts, finished_at, result, error`;
    return rows[0] ? toJob(rows[0]) : null;
  }
  /** locked_at is kept on a finished job (it is when the run started), so the swarm can show how long each agent took. */
  async finish(jobId: string, result: JobResult) {
    await this.db`update jobs set status = 'done', result = ${this.db.json(result as never)}, finished_at = now(), error = null where id = ${jobId}`;
  }
  async failJob(jobId: string, error: string, max: number) {
    const [r] = await this.db<{ status: string }[]>`
      update jobs set attempts = attempts + 1, error = ${error.slice(0, 1000)}, locked_at = null,
        status = case when attempts + 1 >= ${max} then 'dead' else 'pending' end,
        finished_at = case when attempts + 1 >= ${max} then now() else finished_at end
      where id = ${jobId} returning status`;
    return r.status === 'dead' ? ('dead' as const) : ('retry' as const);
  }
  async reset(jobId: string) {
    await this.db`update jobs set status = 'pending', attempts = 0, result = null, finished_at = null, error = null, locked_at = null where id = ${jobId}`;
  }
  /** The session owner is at an event they added: attended edge, evidence "You added this event". */
  async userAddedEvents(sessionId: string, eventIds: string[]) {
    if (!eventIds.length) return;
    const [s] = await this.db`select person_id from sessions where id = ${sessionId}`;
    if (!s?.person_id) return;
    const evs = await this.db`select id, url from events where id = any(${eventIds}::uuid[])`;
    for (const e of evs)
      await addEdge({ src: { kind: 'person', id: s.person_id }, dst: { kind: 'event', id: e.id }, kind: 'attended', evidence: 'You added this event', sourceUrl: e.url, confidence: 0.9 });
  }
  async reapStale(olderThanMs: number, max: number) {
    const rows = await this.db`
      update jobs set attempts = attempts + 1, locked_at = null,
        status = case when attempts + 1 >= ${max} then 'dead' else 'pending' end,
        finished_at = case when attempts + 1 >= ${max} then now() else finished_at end
      where status = 'running' and locked_at < now() - ${olderThanMs / 1000} * interval '1 second' returning id`;
    return rows.length;
  }
}
