import { sql } from './sql';
import { PgJobStore } from './queue.pg';
import { enqueue } from './queue';
import { enqueueRemembered } from './sessions';
import { normName, type Candidate } from './candidates';
import { handleOf } from './agentroles';

/**
 * Pre-research for people who may sign in (scripts/prewarm.mts). Identity is never attached on a name alone:
 * a person is anchored by a profile URL (on their input line, or on the public page that put them in our graph), or by a name search
 * that returns exactly one candidate corroborated by the HackAI event or by an edge to someone tied to it. Everyone else needs a pick.
 */
export interface PrewarmLine { name: string; urls: string[] }

/** `name[, url1, url2...]`; blank lines and lines starting with # are skipped. */
export function parseLine(line: string): PrewarmLine | null {
  const t = line.trim();
  if (!t || t.startsWith('#')) return null;
  const parts = t.split(',').map((p) => p.trim()).filter(Boolean);
  const name = parts[0];
  if (!name || /^https?:\/\//i.test(name)) return null;
  return { name: name.slice(0, 120), urls: parts.slice(1).filter((u) => /^https?:\/\//i.test(u)) };
}

export type PrewarmAnchor =
  | { status: 'anchored'; devpost: string | null; github: string | null; via: 'url' | 'search+corroborated' | 'search+url' }
  | { status: 'needs_pick'; reason: string };

/**
 * The anchoring rule (pure). `corroborated` holds the ids of candidates whose person row has a non-hidden edge to the HackAI event
 * or to someone who does. A line's Devpost/GitHub URL anchors directly; any other URL anchors only the one candidate whose sources include it.
 */
export function decideAnchor(input: { urls: string[]; candidates: Candidate[]; corroborated: Set<string> }): PrewarmAnchor {
  const handles = input.urls.map(handleOf).filter((h): h is NonNullable<typeof h> => !!h);
  if (handles.length) {
    const devpost = handles.find((h) => h.devpost)?.devpost ?? null;
    const github = handles.find((h) => h.github)?.github ?? null;
    return { status: 'anchored', devpost, github, via: 'url' };
  }
  const real = input.candidates.filter((c) => !c.empty && (c.devpost || c.github));
  const k = (u: string) => u.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
  if (input.urls.length) {
    const hit = real.filter((c) => c.sources.some((s) => input.urls.some((u) => k(u) === k(s))));
    if (hit.length === 1) return { status: 'anchored', devpost: hit[0].devpost, github: hit[0].github, via: 'search+url' };
    return { status: 'needs_pick', reason: hit.length ? 'several candidates match the given URL' : 'no candidate matches the given URL' };
  }
  if (real.length !== 1) return { status: 'needs_pick', reason: real.length ? `${real.length} candidates` : 'no candidate found' };
  if (!input.corroborated.has(real[0].id)) return { status: 'needs_pick', reason: 'one candidate, not corroborated by the event or the graph' };
  return { status: 'anchored', devpost: real[0].devpost, github: real[0].github, via: 'search+corroborated' };
}

export const HACKAI_EVENT = '2ea644e0-23f8-49e1-876c-5641d199fbf1';
const NOT_PUBLIC = ['You added this event', "You're here now"];

export async function hackaiEventIds(): Promise<string[]> {
  return (await sql()`select id from events where id = ${HACKAI_EVENT} or merged_into = ${HACKAI_EVENT} or (merged_into is null and (url ilike '%hackai-to%.devpost.com%' or url = 'https://luma.com/hackaistan'))`).map((r) => r.id as string);
}

export interface Seed { id: string; name: string; devpost: string | null; github: string | null; set: 'a' | 'b' | 'c'; shared?: number }

/** (a) people publicly tied to HackAI (hosts, judges, submitters, Luma registrations, posts); not "You added this event" or presence. */
export async function seedA(): Promise<Seed[]> {
  const ev = await hackaiEventIds();
  const rows = await sql()`select distinct p.id, p.name, p.devpost, p.github from edges e join people p on p.id = e.src_id
    where e.dst_id = any(${ev}::uuid[]) and not e.hidden and not p.hidden and e.evidence <> all(${NOT_PUBLIC}::text[])`;
  return rows.map((r) => ({ id: r.id, name: r.name, devpost: r.devpost, github: r.github, set: 'a' as const }));
}

/** (b) everyone in the owner's world (teammates, co-attendees) not already in (a). */
export async function seedB(sessionId: string, exclude: Set<string>): Promise<Seed[]> {
  const rows = await sql()`select distinct p.id, p.name, p.devpost, p.github from session_items i join people p on p.id = i.node_id
    where i.session_id = ${sessionId} and i.kind = 'person' and not p.hidden and p.confidence >= 0.6`;
  return rows.filter((r) => !exclude.has(r.id)).map((r) => ({ id: r.id, name: r.name, devpost: r.devpost, github: r.github, set: 'b' as const }));
}

/** (c) teammates of (a) and (b), ranked by how many of them they share, capped. */
export async function seedC(of: string[], exclude: Set<string>, cap = 1500): Promise<Seed[]> {
  const rows = await sql()`select p.id, p.name, p.devpost, p.github, x.shared from (
      select y as id, count(*)::int as shared from (
        select src_id x, dst_id y from edges where kind = 'teammate' and not hidden and src_id = any(${of}::uuid[])
        union all select dst_id, src_id from edges where kind = 'teammate' and not hidden and dst_id = any(${of}::uuid[])) t group by y) x
    join people p on p.id = x.id where not p.hidden and (p.devpost is not null or p.github is not null)
    order by x.shared desc, p.confidence desc`;
  return rows.filter((r) => !exclude.has(r.id)).slice(0, cap).map((r) => ({ id: r.id, name: r.name, devpost: r.devpost, github: r.github, set: 'c' as const, shared: r.shared }));
}

/** Researched in the last 7 days: their profile job finished within the reuse window (a new session would reuse it anyway). */
export async function researchedRecently(s: { devpost: string | null; github: string | null }): Promise<boolean> {
  const keys = [...(s.devpost ? [`devpost_profile:${s.devpost.toLowerCase()}`] : []), ...(s.github ? [`github_profile:${s.github.toLowerCase()}`] : [])];
  if (!keys.length) return false;
  const [r] = await sql()`select count(*)::int n from jobs where dedupe_key = any(${keys}::text[]) and status = 'done' and finished_at > now() - interval '7 days'`;
  return (r.n as number) === keys.length;
}

/** Candidates whose person row is tied to HackAI directly, or is a teammate of someone who is. */
export async function corroboratedCandidates(cands: Candidate[]): Promise<Set<string>> {
  const ev = await hackaiEventIds();
  const out = new Set<string>();
  for (const c of cands) {
    if (c.empty || (!c.devpost && !c.github)) continue;
    const [p] = c.devpost
      ? await sql()`select id from people where lower(devpost) = ${c.devpost.toLowerCase()} and not hidden limit 1`
      : await sql()`select id from people where lower(github) = ${c.github!.toLowerCase()} and not hidden limit 1`;
    if (!p) continue;
    const [hit] = await sql()`select 1 from edges e where not e.hidden and e.evidence <> all(${NOT_PUBLIC}::text[]) and (
        (e.src_id = ${p.id} and e.dst_id = any(${ev}::uuid[]))
        or (e.kind = 'teammate' and (e.src_id = ${p.id} or e.dst_id = ${p.id}) and exists (
          select 1 from edges h where not h.hidden and h.dst_id = any(${ev}::uuid[]) and h.evidence <> all(${NOT_PUBLIC}::text[])
            and h.src_id = case when e.src_id = ${p.id} then e.dst_id else e.src_id end))) limit 1`;
    if (hit) out.add(c.id);
  }
  return out;
}

/** A prewarm session (status prewarm, test, no location): its jobs rank below every interactive session's in the queue. */
export async function createPrewarmSession(name: string): Promise<string> {
  const [s] = await sql()`insert into sessions (name_input, accepted_terms_at, status, test) values (${name.slice(0, 120)}, now(), 'prewarm', true) returning id`;
  return s.id as string;
}

/** Runs the name search a new session would run (resolve_candidates), so the candidate list is stored. */
export async function enqueueCandidateSearch(sessionId: string, name: string) {
  return enqueue(new PgJobStore(), sessionId, { kind: 'resolve_candidates', key: normName(name), payload: { name: name.trim() } }, 0);
}

/** The same research a pick starts, from the anchor (no name search): profiles at depth 0, then remembered events. */
export async function startAnchoredResearch(sessionId: string, personId: string, a: { devpost: string | null; github: string | null }) {
  const db = sql(), store = new PgJobStore();
  await db`update sessions set person_id = ${personId} where id = ${sessionId}`;
  await db`insert into session_items (session_id, kind, node_id) values (${sessionId}, 'person', ${personId}) on conflict do nothing`;
  const out: string[] = [];
  if (a.devpost) out.push(await enqueue(store, sessionId, { kind: 'devpost_profile', key: a.devpost.toLowerCase(), payload: { username: a.devpost } }, 0));
  if (a.github) out.push(await enqueue(store, sessionId, { kind: 'github_profile', key: a.github.toLowerCase(), payload: { login: a.github } }, 0));
  await enqueueRemembered(sessionId, personId, 'all');
  return out;
}

/** Structural queue load (pending + running, not counting the GPU swarm's own rows). */
export async function openStructuralJobs(): Promise<number> {
  const [r] = await sql()`select count(*)::int n from jobs where status in ('pending', 'running') and kind not like 'agent\\_%' and kind not like 'swarm\\_%'`;
  return r.n as number;
}
