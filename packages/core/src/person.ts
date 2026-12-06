import { randomUUID } from 'node:crypto';
import { sql } from './sql';
import { loadGraph } from './db';
import { knowsWhy, mutualPeople as mutualPeopleOf } from './graph';
import { EXTRACTOR } from './agentroles';

/**
 * One person, opened inside the app (GET /api/sessions/:id/people/:personId). Deterministic SQL over stored data, no model call:
 * only sourced facts (each names a source id from `sources`), nothing merged on a name, public links only (no email, no Instagram).
 * The tier is relative to the viewer (the session's picked person). Opening someone no agent has read yet asks the GPU agents for them
 * (a swarm_person job, claimed ahead of deeper work); `revision` grows as they write.
 */
export type Tier = 'self' | 'known' | 'oneHop' | 'outside';
export interface PersonSource { id: string; url: string; domain: string | null; title: string | null; readBy: 'parser' | typeof EXTRACTOR; recalled: boolean }
export interface PersonDetail {
  person: { id: string; name: string; photo: string | null; headline: string | null; location: string | null; sample: boolean;
    tags: { tag: string; sourceId: string; readBy: 'parser' | typeof EXTRACTOR }[] };
  socials: { kind: 'devpost' | 'github' | 'linkedin' | 'site' | 'x' | 'other'; url: string; handle: string | null; sourceId: string | null }[];
  roles: { company: string; companyId: string; title: string | null; start: string | null; end: string | null; sourceId: string | null; quote: string | null }[];
  schools: { school: string; start: string | null; end: string | null; sourceId: string | null; quote: string | null }[];
  projects: { id: string; name: string; tagline: string | null; event: { id: string; name: string } | null; date: string | null; teammates: { id: string; name: string; photo: string | null }[]; prizes: string[]; url: string; sourceId: string }[];
  events: { id: string; name: string; date: string | null; place: string | null; role: 'attended' | 'organised' | 'judged' | 'spoke' | 'mentored' | 'won'; url: string; sourceId: string | null }[];
  people: { id: string; name: string; photo: string | null; shared: number; projects: number; events: number }[];
  toViewer: { tier: Tier; via: { id: string; name: string }[]; evidence: { text: string; sourceId: string | null }[];
    sharedEvents: { id: string; name: string; date: string | null }[]; mutualPeople: { id: string; name: string }[] };
  sources: PersonSource[];
  freshness: { lastResearchedAt: string | null; agentRunsQueued: number; agentRunsDone: number; requested: boolean };
  revision: number;
  /** Social profiles read through Bright Data (public data only; only profiles in person_links), by network: status 'ok' with what the
   * profile states (headline, bio, follower counts), or 'blocked' (private, refused or failed: nothing stored). Their posts are in
   * GET /api/people/:id/posts. Empty when none was read. */
  social?: Record<string, { status: 'ok' | 'blocked'; handle: string | null; url: string; name?: string | null; headline?: string | null; bio?: string | null;
    company?: string | null; followers?: number | null; following?: number | null; posts?: number | null; reason?: string; fetchedAt: string }>;
}

const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return null; } };
const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
const SOCIAL: Record<string, PersonDetail['socials'][number]['kind'] | null> = { devpost: 'devpost', github: 'github', linkedin: 'linkedin', site: 'site', x: 'x', twitter: 'x', instagram: null, tiktok: null };

/** The viewer's tier for a person (pure): self, known (a stated tie), one hop (a teammate of someone known), else outside. */
export function tierFor(o: { personId: string; meId: string; known: Map<string, string>; teammatesOfPerson: { id: string; name: string; evidence: string; sourceUrl: string | null }[] }):
  { tier: Tier; via: { id: string; name: string }[]; evidence: { text: string; url: string | null }[] } {
  if (o.personId === o.meId) return { tier: 'self', via: [], evidence: [] };
  const direct = o.teammatesOfPerson.filter((t) => t.id === o.meId);
  if (o.known.has(o.personId)) return { tier: 'known', via: [], evidence: direct.length ? direct.map((t) => ({ text: t.evidence, url: t.sourceUrl })) : [{ text: o.known.get(o.personId)!, url: null }] };
  const via = o.teammatesOfPerson.filter((t) => t.id !== o.meId && o.known.has(t.id));
  if (via.length) return { tier: 'oneHop', via: via.slice(0, 5).map((t) => ({ id: t.id, name: t.name })), evidence: via.slice(0, 5).map((t) => ({ text: t.evidence, url: t.sourceUrl })) };
  return { tier: 'outside', via: [], evidence: [] };
}

export async function personDetail(sessionId: string, personId: string): Promise<PersonDetail | null> {
  const db = sql();
  const [[p], links, roles, projects, edges, agentFacts, jobsRow, sample, g] = await Promise.all([
    db`select id, name, photo_url, headline, location, skills, devpost, github, linkedin, x, site, school, source_url, to_jsonb(people)->'social' as social from people where id = ${personId} and not hidden and confidence >= 0.6`,
    db`select platform, handle, url, source from person_links where person_id = ${personId} order by created_at`,
    db`select c.id, c.name, cp.title, cp.evidence, cp.source_url from company_people cp join companies c on c.id = cp.company_id where cp.person_id = ${personId} and not c.hidden`,
    db`select pr.id, pr.name, pr.tagline, pr.url, pr.prizes, pr.winner, ev.id as event_id, ev.name as event_name, ev.starts_at,
        coalesce((select json_agg(json_build_object('id', q.id, 'name', q.name, 'photo', q.photo_url)) from project_members m2 join people q on q.id = m2.person_id
          where m2.project_id = pr.id and q.id <> ${personId} and not q.hidden and q.confidence >= 0.6), '[]') as mates
      from project_members m join projects pr on pr.id = m.project_id left join events ev on ev.id = pr.event_id where m.person_id = ${personId} order by ev.starts_at desc nulls last limit 60`,
    db`select e.kind, e.evidence, e.source_url, e.src_id, e.dst_id, e.dst_kind, e.src_kind, ev.name as ev_name, ev.starts_at, ev.url as ev_url, coalesce(pl.name, ev.place_name) as place,
        q.id as other_id, q.name as other_name, q.photo_url as other_photo
      from edges e left join events ev on e.dst_kind = 'event' and ev.id = e.dst_id left join places pl on pl.id = ev.place_id
        left join people q on e.kind = 'teammate' and q.id = case when e.src_id = ${personId} then e.dst_id else e.src_id end and not q.hidden and q.confidence >= 0.6
      where not e.hidden and (e.src_id = ${personId} or (e.kind = 'teammate' and e.dst_id = ${personId}))
        and e.evidence <> all(${['You added this event']}::text[]) limit 600`,
    db`select f, j.finished_at from jobs j, jsonb_array_elements(case when jsonb_typeof(j.result->'data'->'facts') = 'array' then j.result->'data'->'facts' else '[]' end) f
      where j.dedupe_key = any(${[`agent_profile:person:${personId}`, `agent_company:person:${personId}`]}::text[]) and j.status = 'done'`,
    db`select max(finished_at) filter (where kind in ('devpost_profile', 'github_profile') and status = 'done') as last,
        count(*) filter (where kind like 'agent\\_%' and status in ('pending', 'running'))::int as queued,
        count(*) filter (where kind like 'agent\\_%' and status = 'done')::int as done,
        max(finished_at) filter (where kind like 'agent\\_%') as agent_at,
        count(*) filter (where kind = 'swarm_person' and status in ('pending', 'running'))::int as requested
      from jobs where dedupe_key = any(${[`agent_profile:person:${personId}`, `agent_company:person:${personId}`, `swarm_person:${personId}:${new Date().toISOString().slice(0, 10)}`]}::text[])
        or (kind in ('devpost_profile', 'github_profile') and dedupe_key in (select 'devpost_profile:' || lower(devpost) from people where id = ${personId} and devpost is not null
          union all select 'github_profile:' || lower(github) from people where id = ${personId} and github is not null))`,
    db`select 1 from streetpass_encounters where demo and (a_person = ${personId} or b_person = ${personId}) limit 1`.catch(() => []),
    loadGraph(sessionId).catch(() => null),
  ]);
  if (!p) return null;

  // Sources: every fact names one of these by id.
  const src = new Map<string, { readBy: PersonSource['readBy']; recalled: boolean }>();
  const sid = (url: string | null | undefined, readBy: PersonSource['readBy'] = 'parser'): string | null => {
    if (!url || !/^https?:\/\//.test(url)) return null;
    const u = url.replace(/#.*$/, '');
    if (!src.has(u)) src.set(u, { readBy, recalled: true });
    return `s${[...src.keys()].indexOf(u) + 1}`;
  };
  const profileUrl = p.devpost ? `https://devpost.com/${p.devpost}` : p.github ? `https://github.com/${p.github}` : (p.source_url as string | null);

  const tags: PersonDetail['person']['tags'] = [];
  const seenTag = new Set<string>();
  const ps = p.devpost ? sid(`https://devpost.com/${p.devpost}`) : sid(p.source_url as string | null);
  if (ps) for (const s of (p.skills as string[]) ?? []) if (!seenTag.has(s.toLowerCase())) { seenTag.add(s.toLowerCase()); tags.push({ tag: s.toLowerCase(), sourceId: ps, readBy: 'parser' }); }
  const schools: PersonDetail['schools'] = [];
  for (const r of agentFacts) {
    const f = r.f as { kind?: string; claim?: Record<string, unknown>; quote?: string | null; source?: string; verified?: boolean | null };
    if (f.kind === 'tag' && f.source) {
      const t = String((f.claim as { relation?: string } | undefined)?.relation ?? '').toLowerCase().trim();
      const s = sid(f.source, EXTRACTOR);
      if (t && t.length <= 40 && s && !seenTag.has(t)) { seenTag.add(t); tags.push({ tag: t, sourceId: s, readBy: EXTRACTOR }); }
    }
    if (f.kind === 'school' && f.verified && f.source) {
      const org = String((f.claim as { org?: string } | undefined)?.org ?? '').trim();
      if (org && !schools.some((x) => x.school.toLowerCase() === org.toLowerCase())) schools.push({ school: org, start: null, end: null, sourceId: sid(f.source, EXTRACTOR), quote: f.quote ?? null });
    }
  }
  if (p.school && !schools.some((x) => x.school.toLowerCase() === String(p.school).toLowerCase())) schools.unshift({ school: p.school as string, start: null, end: null, sourceId: sid(profileUrl), quote: null });

  const socials: PersonDetail['socials'] = [];
  const addSocial = (kind: PersonDetail['socials'][number]['kind'] | null, url: string | null, handle: string | null, source: string | null) => {
    if (!kind || !url || !/^https?:\/\//.test(url) || socials.some((s) => s.url.replace(/\/$/, '').toLowerCase() === url.replace(/\/$/, '').toLowerCase())) return;
    socials.push({ kind, url, handle, sourceId: sid(source) });
  };
  if (p.devpost) addSocial('devpost', `https://devpost.com/${p.devpost}`, p.devpost as string, `https://devpost.com/${p.devpost}`);
  if (p.github) addSocial('github', `https://github.com/${p.github}`, p.github as string, `https://github.com/${p.github}`);
  for (const l of links) addSocial(SOCIAL[String(l.platform)] === undefined ? 'other' : SOCIAL[String(l.platform)], l.url as string, (l.handle as string | null) ?? null, /^https?:/.test(String(l.source)) ? String(l.source) : `https://${l.source}`);
  if (p.linkedin) addSocial('linkedin', /^https?:/.test(p.linkedin) ? p.linkedin : `https://www.linkedin.com/in/${p.linkedin}`, null, profileUrl);
  if (p.site) addSocial('site', p.site as string, null, profileUrl);

  const rolesOut: PersonDetail['roles'] = roles.map((r) => {
    const agent = /\(read by an agent\)/.test(String(r.evidence));
    const q = /"([^"]+)"/.exec(String(r.evidence))?.[1] ?? null;
    return { company: r.name as string, companyId: r.id as string, title: (r.title as string | null) ?? null, start: null, end: null, sourceId: sid(r.source_url as string | null, agent ? EXTRACTOR : 'parser'), quote: q ?? (agent ? null : String(r.evidence).slice(0, 200)) };
  });

  const projOut: PersonDetail['projects'] = projects.map((r) => ({ id: r.id, name: r.name, tagline: r.tagline ?? null, event: r.event_id ? { id: r.event_id, name: r.event_name } : null, date: iso(r.starts_at),
    teammates: (r.mates as { id: string; name: string; photo: string | null }[]).slice(0, 8), prizes: (r.prizes as string[]) ?? [], url: r.url, sourceId: sid(r.url)! }));

  // Events: one row per event with the strongest stated role; a winning project makes it "won".
  const evRole = new Map<string, PersonDetail['events'][number]>();
  const rank = { won: 6, organised: 5, judged: 4, spoke: 3, mentored: 2, attended: 1 } as const;
  const put = (e: PersonDetail['events'][number]) => { const prev = evRole.get(e.id); if (!prev || rank[e.role] > rank[prev.role]) evRole.set(e.id, e); };
  const mates = new Map<string, { id: string; name: string; photo: string | null; projects: number; events: number; evidence: string; url: string | null }>();
  for (const e of edges) {
    if (e.dst_kind === 'event' && e.src_id === personId && e.ev_name) {
      const ev = String(e.evidence).toLowerCase();
      const role = e.kind === 'hosted' ? 'organised' : e.kind === 'role_at' ? (/judge/.test(ev) ? 'judged' : /speak/.test(ev) ? 'spoke' : /mentor/.test(ev) ? 'mentored' : 'attended') : 'attended';
      put({ id: e.dst_id, name: e.ev_name, date: iso(e.starts_at), place: e.place ?? null, role, url: e.ev_url, sourceId: sid(e.source_url, /read by an agent/.test(ev) ? EXTRACTOR : 'parser') });
    }
    if (e.kind === 'teammate' && e.other_id) {
      const m = mates.get(e.other_id) ?? { id: e.other_id, name: e.other_name, photo: e.other_photo ?? null, projects: 0, events: 0, evidence: e.evidence, url: e.source_url };
      m.projects++;
      mates.set(e.other_id, m);
    }
  }
  for (const r of projects) if (r.winner && r.event_id) { const prev = evRole.get(r.event_id); put({ id: r.event_id, name: r.event_name, date: iso(r.starts_at), place: prev?.place ?? null, role: 'won', url: prev?.url ?? r.url, sourceId: sid(r.url) }); }
  const events = [...evRole.values()].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));

  // To the viewer.
  const meId = g?.meId ?? '';
  const known = g ? knowsWhy(g) : new Map<string, string>();
  const t = tierFor({ personId, meId, known, teammatesOfPerson: [...mates.values()].map((m) => ({ id: m.id, name: m.name, evidence: m.evidence, sourceUrl: m.url })) });
  const myEvents = new Set(g ? g.edges.filter((e) => e.src.id === meId && e.dst.kind === 'event' && e.evidence !== 'You added this event').map((e) => e.dst.id) : []);
  const sharedEvents = events.filter((e) => myEvents.has(e.id)).map((e) => ({ id: e.id, name: e.name, date: e.date }));
  // the same "people you both know" every answer counts (graph.ts mutualPeople), not only shared teammates
  const mutualPeople = g && g.people[personId] ? mutualPeopleOf(g, meId, personId).map((id) => ({ id, name: g.people[id]?.name ?? 'Someone' })).slice(0, 12)
    : [...mates.values()].filter((m) => m.id !== meId && known.has(m.id)).slice(0, 12).map((m) => ({ id: m.id, name: m.name }));

  const urls = [...src.keys()];
  const titles = urls.length ? await db`select url, title from sources where url = any(${urls}::text[])` : [];
  const sources: PersonSource[] = urls.map((u, i) => ({ id: `s${i + 1}`, url: u, domain: hostOf(u), title: (titles.find((x) => x.url === u)?.title as string | undefined)?.slice(0, 160) ?? null, readBy: src.get(u)!.readBy, recalled: true }));

  const j = jobsRow[0] ?? {};
  // Not read by any agent yet and nothing queued: ask the GPU agents (interactive priority; idempotent per person and day).
  let requested = Number(j.requested ?? 0) > 0;
  if (!requested && Number(j.done ?? 0) === 0 && Number(j.queued ?? 0) === 0) requested = await requestPersonAgents(sessionId, personId).catch(() => false);
  const revision = Number(j.done ?? 0) * 1_000_000 + (j.agent_at ? Math.floor(new Date(j.agent_at).getTime() / 1000) % 1_000_000 : 0);

  return {
    person: { id: p.id, name: p.name, photo: p.photo_url ?? null, headline: p.headline ?? null, location: p.location ?? null, sample: sample.length > 0 && personId !== meId && !g?.people[personId], tags },
    socials, roles: rolesOut, schools, projects: projOut, events,
    people: [...mates.values()].sort((a, b) => b.projects - a.projects).slice(0, 20).map((m) => ({ id: m.id, name: m.name, photo: m.photo, shared: m.projects, projects: m.projects, events: 0 })),
    toViewer: { tier: t.tier, via: t.via, evidence: t.evidence.map((e) => ({ text: e.text, sourceId: sid(e.url) })), sharedEvents, mutualPeople },
    sources,
    freshness: { lastResearchedAt: iso(j.last), agentRunsQueued: Number(j.queued ?? 0), agentRunsDone: Number(j.done ?? 0), requested },
    revision,
    social: (p.social && typeof p.social === 'object' ? p.social : {}) as PersonDetail['social'],
  };
}

/** Asks the worker's GPU agents to read one person (a swarm_person job, unlinked so it is claimed ahead of deeper work). One per person per day. */
export async function requestPersonAgents(sessionId: string, personId: string): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  const [r] = await sql()`insert into jobs (id, kind, dedupe_key, payload) values (${randomUUID()}, 'swarm_person', ${`swarm_person:${personId}:${day}`}, ${sql().json({ sessionId, personId } as never)})
    on conflict (dedupe_key) do nothing returning id`;
  return !!r;
}
