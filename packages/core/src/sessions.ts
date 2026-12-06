import { sql } from './sql';
import { sessionSwarm, swarmForget } from './swarm';
import { agentTotals } from './swarmrun';
import { upsertPerson, addEdge, HERE_NOW, LUMA_GOING, forgetGraphs, loadGraph } from './db';
import { networkSize } from './graph';
import { emptyCandidate, heldCandidatesSoon, mergeHeld, normName, profileLinks, type Candidate } from './candidates';
import { PgJobStore } from './queue.pg';
import { enqueue, type EnqueueOutcome } from './queue';
import { classifyEventUrl, classifyUserEventUrl } from './luma';
import type { AgentEvent } from './types';
import { splitEventMessage } from './agentroles';
import { recordPing } from './streetpass';

const store = () => new PgJobStore();

/** Display names: no control or bidi-override characters, collapsed whitespace, cut by code points (never inside an emoji). */
export function cleanName(raw: string, max = 120): string {
  const t = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...t].slice(0, max).join('').trim();
}

export async function createSession(name: string, lat: number | null, lng: number | null, test = false): Promise<string> {
  const [s] = await sql()`insert into sessions (name_input, lat, lng, accepted_terms_at, status, test)
    values (${cleanName(name)}, ${lat}, ${lng}, now(), 'candidates', ${test}) returning id`;
  const id = s.id as string;
  await enqueue(store(), id, { kind: 'resolve_candidates', key: normName(name), payload: { name: name.trim() } }, 0);
  return id;
}

export async function getSession(id: string) {
  const [s] = await sql()`select id, name_input, lat, lng, person_id, status, test from sessions where id = ${id}`;
  return s ?? null;
}

const CANDIDATE_CAP_MS = Number(process.env.CANDIDATE_CAP_MS ?? 12_000);

export type CandidateList = { status: 'pending' | 'ready'; candidates: Candidate[]; stillLooking?: boolean };
/**
 * The picker's state from the lookup job and the session's age. Pure.
 * - stillLooking is true only while a lookup job is pending or running AND the cap has not passed: a finished, dead or missing job, or
 *   any job past the cap, never keeps the page on "Still looking" (the list it has is final; a late result still reaches the page).
 * - People we already hold are on the list from the first answer (no wait for the web lookup), always first.
 */
export function candidateState(o: { name: string; job: { status: string; result?: { data?: { candidates?: Candidate[] } } | null } | null | undefined; ageMs: number; held: Candidate[]; capMs?: number }): CandidateList {
  const cap = o.capMs ?? CANDIDATE_CAP_MS;
  const st = o.job?.status;
  if (st === 'done') return { status: 'ready', candidates: mergeHeld(o.name, o.held, o.job?.result?.data?.candidates ?? []) };
  const searching = (st === 'pending' || st === 'running') && o.ageMs < cap;
  if (searching && !o.held.length) return { status: 'pending', candidates: [] };
  return { status: 'ready', candidates: mergeHeld(o.name, o.held, []), ...(searching ? { stillLooking: true } : {}) };
}

export async function getCandidates(sessionId: string): Promise<CandidateList | null> {
  const s = await getSession(sessionId);
  if (!s) return null;
  const [[job], [age], held] = await Promise.all([
    sql()`select status, result from jobs where dedupe_key = ${'resolve_candidates:' + normName(s.name_input)}`,
    sql()`select extract(epoch from now() - created_at) * 1000 as ms from sessions where id = ${sessionId}`,
    heldCandidatesSoon(s.name_input),
  ]);
  const r = candidateState({ name: s.name_input, job: job as never, ageMs: Number(age?.ms ?? 0), held });
  return r.status === 'ready' ? { ...r, candidates: await linkedProfilesSoon(await pinnedPhotos(r.candidates)) } : r;
}

/** One candidate by id for this session's name, without the display work (photos, linked profiles): the pick answers fast. */
async function candidateFor(name: string, candidateId: string): Promise<Candidate | undefined> {
  if (candidateId === 'empty') return emptyCandidate(name);
  // An id from the held list is accepted whatever the lookup later found, but only for this name.
  const held = (await heldCandidatesSoon(name)).find((c) => c.id === candidateId);
  if (held) return held;
  const [job] = await sql()`select result from jobs where dedupe_key = ${'resolve_candidates:' + normName(name)} and status = 'done'`;
  return ((job?.result?.data?.candidates ?? []) as Candidate[]).find((c) => c.id === candidateId && !c.empty);
}

/** A candidate we hold shows every profile tied to them in person_links (LinkedIn, Instagram, X, their site, GitHub, Devpost), not only the
 * page the cached lookup found them on. One query for the whole list; a failure leaves the list as it was. */
const LINKS_BUDGET_MS = 400;
/** linkedProfiles within a short budget: the list never waits on it. Past the budget the list goes out as it is, and the next poll
 * (the page asks once more when a card has few profiles) brings the links. */
function linkedProfilesSoon(cands: Candidate[]): Promise<Candidate[]> {
  return Promise.race([linkedProfiles(cands), new Promise<Candidate[]>((res) => setTimeout(() => res(cands), LINKS_BUDGET_MS))]);
}
async function linkedProfiles(cands: Candidate[]): Promise<Candidate[]> {
  const handles = cands.map((c) => c.devpost?.toLowerCase()).filter((h): h is string => !!h);
  const ids = cands.map((c) => c.personId).filter((v): v is string => !!v);
  if (!handles.length && !ids.length) return cands;
  const rows = await sql()<{ id: string; h: string | null; github: string | null; links: string[] }[]>`
    select p.id, lower(p.devpost) as h, p.github, coalesce(array_agg(l.url order by l.created_at) filter (where l.url is not null), '{}') as links
    from people p left join person_links l on l.person_id = p.id
    where not p.hidden and (lower(p.devpost) = any(${handles}::text[]) or p.id = any(${ids}::uuid[])) group by p.id`.catch(() => []);
  if (!rows.length) return cands;
  return cands.map((c) => {
    const r = rows.find((x) => (c.personId && x.id === c.personId) || (c.devpost && x.h === c.devpost.toLowerCase()));
    if (!r) return c;
    const all = profileLinks(c.devpost, c.github ?? r.github, [...c.sources, ...r.links]);
    return all.length > c.sources.length ? { ...c, sources: all } : c;
  });
}

/** A candidate whose person chose their own photo (people.photo_pinned) shows that photo, not the one the cached lookup saw. */
async function pinnedPhotos(cands: Candidate[]): Promise<Candidate[]> {
  const handles = cands.map((c) => c.devpost?.toLowerCase()).filter((h): h is string => !!h);
  if (!handles.length) return cands;
  const rows = await sql()`select lower(devpost) as h, photo_url from people where photo_pinned and lower(devpost) = any(${handles}::text[])`.catch(() => []);
  if (!rows.length) return cands;
  const by = new Map(rows.map((r) => [r.h as string, r.photo_url as string | null]));
  return cands.map((c) => (c.devpost && by.has(c.devpost.toLowerCase()) ? { ...c, photoUrl: by.get(c.devpost.toLowerCase()) ?? c.photoUrl } : c));
}

export async function pickCandidate(sessionId: string, candidateId: string): Promise<{ personId: string } | { error: string }> {
  const s = await getSession(sessionId);
  if (!s) return { error: 'unknown session' };
  // "Start with just my name" never waits for the lookup: it needs nothing the lookup finds.
  const cand = await candidateFor(s.name_input, candidateId);
  if (!cand) return { error: 'unknown candidate' };
  const db = sql();
  // A person we already hold is picked as that row.
  const held = cand.personId ? (await db`select id, name from people where id = ${cand.personId} and not hidden`)[0] : undefined;
  const person = held ? { id: held.id as string, name: held.name as string }
    : cand.empty
    ? await upsertPerson({ name: s.name_input, confidence: 0.9 }, `rooms:session:${sessionId}`)
    : await upsertPerson({ name: cand.name, devpost: cand.devpost, github: cand.github, photoUrl: cand.photoUrl, headline: cand.headline, confidence: 0.95 }, cand.sources[0] ?? '');
  // Idempotent: the same pick sent again (a retry after a dropped reply) changes nothing and starts nothing twice.
  if (s.person_id === person.id && s.status !== 'candidates') return { personId: person.id };
  swarmForget(sessionId);
  await Promise.all([
    db`update sessions set person_id = ${person.id}, status = 'picked' where id = ${sessionId}`,
    db`insert into session_items (session_id, kind, node_id) values (${sessionId}, 'person', ${person.id}) on conflict do nothing`,
    db`insert into agent_events (session_id, agent, status, message) values (${sessionId}, 'rooms', 'done', ${'Starting from ' + person.name})`,
  ]);

  // Respond now; queueing the first jobs and checking presence continue in the background.
  void (async () => {
    const jobs = store();
    // A person we already hold (or a profile that turns out to be one) arrives with what we stored about them, before ready can flip
    // (status is still 'picked'): their events (HackAI as host, judge or guest), the people their own edges name and their places. A cached
    // profile job delivers no follow-ups, so without this a fresh, already-researched person opened as a one-item map.
    if (!cand.empty) await seedFromStored(sessionId, person.id).catch((e) => console.error('seed from stored failed', sessionId, String(e)));
    // Presence first: the event the user is at now is queued (depth 0) before any other job exists, so ready cannot flip without it.
    await markPresence(sessionId, person.id, s.lat, s.lng, !!s.test);
    if (cand.devpost) await enqueue(jobs, sessionId, { kind: 'devpost_profile', key: cand.devpost.toLowerCase(), payload: { username: cand.devpost } }, 0);
    if (cand.github) await enqueue(jobs, sessionId, { kind: 'github_profile', key: cand.github.toLowerCase(), payload: { login: cand.github } }, 0);
    // Their public GitHub relationships as ties (in the background: depth 3 never holds ready). Keyed by person, so a returning viewer's cached run links its people at once.
    const [gh] = await db`select github from people where id = ${person.id}`.catch(() => []);
    if (gh?.github) await enqueue(jobs, sessionId, { kind: 'github_ties', key: person.id, payload: { personId: person.id, login: gh.github } }, 3);
    // People named with them in their own public LinkedIn posts (only a profile already in their person_links; once a week per profile).
    const [li] = await db`select url from person_links where person_id = ${person.id} and platform = 'linkedin' and url ~* 'linkedin\\.com/in/' limit 1`.catch(() => []);
    if (li?.url && process.env.BRIGHTDATA_API_KEY) await enqueue(jobs, sessionId, { kind: 'linkedin_ties', key: person.id, payload: { personId: person.id, url: li.url } }, 3);
    // Events the owner is registered for that have not ended (HackAI) are part of ready; finished ones arrive in the background after it.
    await enqueueRemembered(sessionId, person.id, 'front');
    await db`update sessions set status = 'building' where id = ${sessionId}`;
    await enqueueRemembered(sessionId, person.id, 'late');
  })().catch(async (e) => { console.error('pick follow-up failed (presence or first jobs)', sessionId, String(e)); await sql()`update sessions set status = 'building' where id = ${sessionId}`; });
  // Warm the swarm view now (stored pages, configured run size, session totals), so the launch's first poll is answered from memory.
  swarmForget(sessionId);
  void sessionSwarm(sessionId).catch(() => null);
  void agentTotals(sessionId).catch(() => null);
  return { personId: person.id };
}

/** Evidence a session writes for its own visitor (an event they pasted, their shared location): never public evidence about anyone else. */
export const SESSION_EVIDENCE = ['You added this event', HERE_NOW];

/**
 * Fills a session's items from the stored edges of its person (no reading, no new edges): the events, people and places those edges name.
 * Returns how many items were added.
 */
export async function seedFromStored(sessionId: string, personId: string): Promise<number> {
  const rows = await sql()`insert into session_items (session_id, kind, node_id)
    select ${sessionId}::uuid, x.kind, x.id from (
      select distinct 'event' as kind, coalesce(ev.merged_into, ev.id) as id from edges e join events ev on ev.id = e.dst_id
        where e.src_id = ${personId} and e.dst_kind = 'event' and not e.hidden and e.evidence <> all(${SESSION_EVIDENCE}::text[])
      union
      select distinct 'person', p.id from edges e join people p on p.id = (case when e.src_id = ${personId} then e.dst_id else e.src_id end)
        where (e.src_id = ${personId} or e.dst_id = ${personId}) and e.src_kind = 'person' and e.dst_kind = 'person' and not e.hidden
          and e.confidence >= 0.6 and not p.hidden and p.confidence >= 0.6 and p.id <> ${personId}
      union
      select distinct 'place', coalesce(pl.merged_into, pl.id) from edges e join places pl on pl.id = e.dst_id
        where e.src_id = ${personId} and e.dst_kind = 'place' and not e.hidden and not pl.hidden
    ) x limit 400
    on conflict do nothing returning seq`;
  if (rows.length) forgetGraphs();
  return rows.length;
}

/**
 * Events this person is registered for on Luma (their own data, added with scripts/attended.mts) are read again in every new session, so their hosts come in.
 * Only that evidence counts: an event someone pasted into another session ("You added this event") never follows the person into new sessions.
 * `front`: the ones that have not ended (HackAI when it is on now, next week's meetup) are depth 0 and part of ready, whether or not location is on.
 * `late`: finished ones are depth 3, read after the Devpost chain and never counted by ready.
 */
export async function enqueueRemembered(sessionId: string, personId: string, phase: 'front' | 'late' | 'all' = 'all'): Promise<number> {
  const rows = await sql()`select ev.url, ev.kind, ev.starts_at, ev.ends_at from edges ed join events ev on ev.id = ed.dst_id
    where ed.src_id = ${personId} and ed.kind = 'attended' and ed.evidence like ${LUMA_GOING + '%'} and not ed.hidden and ev.merged_into is null`;
  const now = Date.now();
  const live = (r: { starts_at: Date | null; ends_at: Date | null; kind: string }) => !!r.starts_at && (r.ends_at ? +r.ends_at : +r.starts_at + (r.kind === 'hackathon' ? 48 : 4) * 3600_000) >= now;
  let n = 0;
  for (const r of rows) {
    const spec = classifyEventUrl(r.url as string); if (!spec) continue;
    const front = live(r as never);
    if (phase === 'front' && !front) continue;
    if (phase === 'late' && front) continue;
    n++;
    await enqueue(store(), sessionId, spec, front ? 0 : 3);
  }
  return n;
}

const HERE_RADIUS_M = 300;

/** If the session's location is at an event that is on right now, the owner is there: add the attended edge and pull in the event page. */
export async function markPresence(sessionId: string, personId: string, lat: number | null, lng: number | null, test = false) {
  if (lat == null || lng == null) return [];
  const db = sql();
  const rows = await db`select id, name, url, kind from events
    where merged_into is null and (not city or kind = 'hackathon') and lat is not null and lng is not null and starts_at is not null and starts_at <= now()
      and coalesce(ends_at, starts_at + (case when kind = 'hackathon' then interval '48 hours' else interval '4 hours' end)) >= now()
      and 6371000 * 2 * asin(sqrt(power(sin(radians(lat - ${lat}) / 2), 2) + cos(radians(${lat})) * cos(radians(lat)) * power(sin(radians(lng - ${lng}) / 2), 2))) <= ${HERE_RADIUS_M}`;
  for (const ev of rows) {
    // Test sessions never leave a presence edge that other sessions could see.
    if (!test) await addEdge({ src: { kind: 'person', id: personId }, dst: { kind: 'event', id: ev.id }, kind: 'attended', evidence: HERE_NOW, sourceUrl: ev.url + '#here', confidence: 0.9 });
    await db`insert into session_items (session_id, kind, node_id) values (${sessionId}, 'event', ${ev.id}) on conflict do nothing`;
    await db`insert into agent_events (session_id, agent, status, message, url) values (${sessionId}, 'rooms', 'done', ${`Your shared location is at ${ev.name}, which is on now, so you're marked as attending`}, ${ev.url})`;
    const spec = classifyEventUrl(ev.url);
    if (spec) await enqueue(store(), sessionId, spec, 0);
  }
  return rows.map((r) => r.name as string);
}

export async function addEventUrl(sessionId: string, url: string): Promise<{ outcome: EnqueueOutcome; kind: string; eventId?: string } | null> {
  const spec = classifyUserEventUrl(url);
  if (!spec) return null;
  // An event we already store (the city layer) is in the graph straight away; the page is still read for hosts and details.
  const stored = spec.kind === 'luma_event' ? [String(spec.payload.url)] : spec.kind === 'devpost_hackathon' ? [`https://${spec.payload.subdomain}.devpost.com`, `https://${spec.payload.subdomain}.devpost.com/`] : [];
  let eventId: string | undefined;
  if (stored.length) {
    const db = sql();
    const [ev] = await db`select id, url from events where merged_into is null and url = any(${stored}) limit 1`;
    const [s] = await db`select person_id from sessions where id = ${sessionId}`;
    if (ev) {
      eventId = ev.id as string;
      await db`insert into session_items (session_id, kind, node_id) values (${sessionId}, 'event', ${ev.id}) on conflict do nothing`;
      if (s?.person_id) await addEdge({ src: { kind: 'person', id: s.person_id }, dst: { kind: 'event', id: ev.id }, kind: 'attended', evidence: 'You added this event', sourceUrl: ev.url, confidence: 0.9 });
      forgetGraphs();
    }
  }
  const outcome = await enqueue(store(), sessionId, spec, 0);
  return { outcome, kind: spec.kind, ...(eventId ? { eventId } : {}) };
}

export async function hidePerson(id: string): Promise<boolean> {
  const rows = await sql()`update people set hidden = true where id = ${id} returning id`;
  forgetGraphs();
  return rows.length > 0;
}

export async function stats() {
  const [r] = await sql()`select
    (select count(*)::int from sessions) as sessions,
    (select count(*)::int from jobs where status = 'running') as running,
    (select count(*)::int from sources) as pages`;
  return { sessions: r.sessions as number, agentsRunning: r.running as number, pagesRead: r.pages as number };
}

export async function sessionStatus(sessionId: string) {
  const [r, totals] = await Promise.all([sessionReadiness(sessionId), sessionTotals(sessionId)]);
  // Once the map is up, people and events are what is on it (networkSize): the same numbers the chat and the briefing say.
  if (r.ready) {
    const g = await loadGraph(sessionId).catch(() => null);
    if (g?.meId) { totals.peopleFound = networkSize(g); totals.eventsFound = Object.keys(g.events).length; }
  }
  return { ...r, ...totals };
}

/** The session's job counts and whether it is ready (depth 0-1 in) and settled (all drained): the one definition used by status, swarm and briefing. */
export async function sessionReadiness(sessionId: string) {
  const s = await getSession(sessionId);
  const [o] = await sql()`select
    (select count(*) from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = ${sessionId} and j.status = 'pending')::int as pending,
    (select count(*) from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = ${sessionId} and j.status = 'running')::int as running,
    (select count(*) from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = ${sessionId} and j.status = 'done')::int as done,
    (select count(*) from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = ${sessionId} and j.status = 'dead')::int as dead,
    (select count(*) from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = ${sessionId} and j.kind not like 'agent\\_%' and (j.status in ('pending','running') or sj.delivering))::int as open_all,
    (select count(*) from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = ${sessionId} and sj.depth <= 1 and (j.status in ('pending','running') or sj.delivering))::int as open_shallow,
    (select count(*) from session_jobs where session_id = ${sessionId})::int as total,
    extract(epoch from now() - greatest(
      coalesce((select max(at) from agent_events where session_id = ${sessionId} and agent not like 'agent\\_%'), 'epoch'),
      coalesce((select max(added_at) from session_items where session_id = ${sessionId}), 'epoch')))::float as quiet_s,
    extract(epoch from now() - coalesce((select max(greatest(coalesce(j.finished_at, 'epoch'), coalesce(j.locked_at, 'epoch'))) from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = ${sessionId} and sj.depth <= 1), 'epoch'))::float as quiet_shallow_s`;
  // ready: the owner's own profile, teammates and hackathons (depth 0-1) are in; later depth-2 results are quiet additions.
  // settled: nothing left to do at all. Both need a short quiet period so cached chains that are still delivering do not count.
  const base = s?.person_id != null && s.status === 'building' && (o.total as number) > 0;
  // ready only waits on depth 0-1 activity: a long stream of cached depth-2/3 deliveries must not keep the door closed.
  const started = base && (o.quiet_s as number) > 0.6;
  const readyQuiet = base && (o.quiet_shallow_s as number) > 0.6;
  return { status: (s?.status as string) ?? 'unknown', pending: o.pending as number, running: o.running as number, done: o.done as number, dead: o.dead as number,
    ready: readyQuiet && o.open_shallow === 0, settled: started && o.open_all === 0 };
}

export async function agentEventsAfter(sessionId: string, after: number): Promise<AgentEvent[]> {
  const rows = await sql()`select seq, at, agent, status, message, url from agent_events where session_id = ${sessionId} and seq > ${after} order by seq limit 200`;
  return rows.map((r) => {
    const { message, data } = splitEventMessage(r.message as string);
    return { seq: Number(r.seq), at: new Date(r.at).toISOString(), agent: r.agent, status: r.status, message, url: r.url, ...(data ? { data } : {}) };
  });
}

export async function itemsAfter(sessionId: string, after: number) {
  const rows = await sql()`select seq, kind, node_id, added_at from session_items where session_id = ${sessionId} and seq > ${after} order by seq limit 200`;
  return rows.map((r) => ({ seq: Number(r.seq), kind: r.kind as string, nodeId: r.node_id as string, addedAt: new Date(r.added_at).toISOString() }));
}

/** Live totals for one session, shown while the world builds. */
export async function sessionTotals(sessionId: string) {
  const [r] = await sql()`select
    (select count(distinct u)::int from (
       select url as u from agent_events where session_id = ${sessionId} and url is not null
       union select j.result->>'url' from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = ${sessionId} and j.status = 'done' and j.result->>'url' is not null) x) as pages,
    (select count(distinct substring(url from '^https?://([^/]+)'))::int from agent_events where session_id = ${sessionId} and url is not null) as hosts,
    (select count(*)::int from agent_events where session_id = ${sessionId} and status = 'running' and agent in ('resolve', 'place', 'resolve_candidates', 'place_research')) as searches,
    (select count(distinct p.id)::int from session_items i join people p on p.id = i.node_id
       where i.session_id = ${sessionId} and i.kind = 'person' and not p.hidden and p.confidence >= 0.6 and p.id is distinct from (select person_id from sessions where id = ${sessionId})) as people,
    (select count(distinct coalesce(e.merged_into, e.id))::int from session_items i join events e on e.id = i.node_id where i.session_id = ${sessionId} and i.kind = 'event') as events,
    (select count(*)::int from edges e where exists (select 1 from session_items i where i.session_id = ${sessionId} and i.node_id = e.src_id)
       and exists (select 1 from session_items i where i.session_id = ${sessionId} and i.node_id = e.dst_id)) as links`;
  return { pagesRead: r.pages as number, sourcesSearched: (r.hosts as number) + (r.searches as number), peopleFound: r.people as number, eventsFound: r.events as number, linksFound: r.links as number };
}

/** Starts a session for a known Devpost username without the name search (used by the load test). */
export async function startSessionForDevpost(name: string, devpost: string, test = false): Promise<string> {
  const sessionId = await createSession(name, null, null, test);
  const db = sql();
  const person = await upsertPerson({ name, devpost, confidence: 0.95 }, `https://devpost.com/${devpost}`);
  await db`update sessions set person_id = ${person.id}, status = 'building' where id = ${sessionId}`;
  await db`insert into session_items (session_id, kind, node_id) values (${sessionId}, 'person', ${person.id}) on conflict do nothing`;
  await enqueue(store(), sessionId, { kind: 'devpost_profile', key: devpost.toLowerCase(), payload: { username: devpost } }, 0);
  await enqueueRemembered(sessionId, person.id, 'all');
  return sessionId;
}

/**
 * The client's location signal for a session. With coordinates: store them and check presence now. With null (location turned off):
 * forget the coordinates and hide this person's "You're here now" edges so nothing says they are somewhere.
 */
export async function setSessionLocation(sessionId: string, lat: number | null, lng: number | null, opts: { testToken?: boolean } = {}): Promise<{ passes: { personId: string; fresh: boolean }[] } | false> {
  const s = await getSession(sessionId);
  if (!s) return false;
  let passes: { personId: string; fresh: boolean }[] = [];
  const db = sql();
  const on = lat != null && lng != null;
  await db`update sessions set lat = ${on ? lat : null}, lng = ${on ? lng : null} where id = ${sessionId}`;
  if (s.person_id) {
    if (on) await markPresence(sessionId, s.person_id as string, lat, lng, !!s.test).catch((e) => console.error('presence failed', String(e)));
    else await db`update edges set hidden = true where src_id = ${s.person_id} and evidence = ${HERE_NOW} and not hidden`;
    // StreetPass rides on the location call: a ping is recorded and matched only while the person has it on (recordPing checks).
    if (on) passes = await recordPing(sessionId, lat, lng, opts).catch((e) => { console.error('streetpass ping failed', String(e)); return []; });
    forgetGraphs();
  }
  return { passes };
}
