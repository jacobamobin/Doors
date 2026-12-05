// Reads over the deep hackathon tables (events.event_details, projects, project_members): the details API and the chat fast paths.
import { sql } from './sql';
import { techKey } from './hackdeep';
import { isAllDay } from './cityq';

export interface EventDetails {
  event: { id: string; name: string; url: string; startsAt: string | null; endsAt: string | null; allDay: boolean; placeName: string | null; lat: number | null; lng: number | null; registered: number | null; coverUrl: string | null };
  sponsors: { name: string; tier: string | null; url: string | null }[];
  judges: { personId: string | null; name: string; title: string | null }[];
  tracks: { name: string; prize: string | null }[];
  winners: { projectId: string; name: string; prize: string }[];
  projects: { id: string; name: string; tagline: string | null; url: string; builtWith: string[]; team: { personId: string; name: string }[]; prizes: string[] }[];
  stats: { projects: number; people: number; registered: number | null };
}

/** "Winner, 1st Place Prize — Hack the Valley X" -> "1st Place Prize". */
export const prizeName = (award: string) => award.replace(/^winner,\s*/i, '').replace(/\s+[—–-]\s+[^—–-]+$/, '').trim() || award;

export async function eventDetails(eventId: string, o: { projectLimit?: number; projectOffset?: number } = {}): Promise<EventDetails | null> {
  const db = sql();
  const [e] = await db`select id, name, url, starts_at, ends_at, place_name, lat, lng, attendee_count, cover_url, event_details from events where id = coalesce((select merged_into from events where id = ${eventId}), ${eventId}::uuid)`;
  if (!e) return null;
  const d = (e.event_details ?? {}) as { sponsors?: { name: string; tier: string | null; url: string | null }[]; tracks?: { name: string; prize: string | null }[]; judges?: { name: string; title: string | null }[] };
  const ids = (await db`select id from events where id = ${e.id} or merged_into = ${e.id}`).map((r) => r.id as string);
  const [projs, judgeRows, [{ n: people }]] = await Promise.all([
    db`select p.id, p.name, p.tagline, p.url, p.built_with, p.prizes, p.winner,
         coalesce((select json_agg(json_build_object('personId', m.person_id, 'name', pe.name) order by pe.name) from project_members m join people pe on pe.id = m.person_id where m.project_id = p.id and not pe.hidden), '[]') as team
       from projects p where p.event_id = any(${ids}::uuid[]) order by p.winner desc, p.name limit ${Math.min(o.projectLimit ?? 60, 300)} offset ${Math.max(o.projectOffset ?? 0, 0)}`,
    db`select pe.id, pe.name, ed.evidence from edges ed join people pe on pe.id = ed.src_id where ed.kind = 'role_at' and ed.evidence like 'Judge at %' and not ed.hidden and not pe.hidden and ed.dst_id = any(${ids}::uuid[])`,
    db`select count(distinct m.person_id)::int n from project_members m join projects p on p.id = m.project_id where p.event_id = any(${ids}::uuid[])`,
  ]);
  const [{ n: total }] = await db`select count(*)::int n from projects where event_id = any(${ids}::uuid[])`;
  const win = await db`select id, name, prizes from projects where event_id = any(${ids}::uuid[]) and winner`;
  const seen = new Set<string>();
  const judges = judgeRows.map((r) => ({ personId: r.id as string, name: r.name as string, title: (/^Judge at [^:]*:\s*(.+)$/.exec(r.evidence as string)?.[1] ?? null) })).filter((j) => !seen.has(j.personId) && seen.add(j.personId));
  const named = new Set(judges.map((j) => j.name.toLowerCase()));
  for (const j of d.judges ?? []) if (!named.has(j.name.toLowerCase()) && /\s/.test(j.name)) judges.push({ personId: null as unknown as string, name: j.name, title: j.title });
  const st = e.starts_at ? new Date(e.starts_at).toISOString() : null, en = e.ends_at ? new Date(e.ends_at).toISOString() : null;
  return {
    event: { id: e.id, name: e.name, url: e.url, startsAt: st, endsAt: en, allDay: isAllDay(st, en), placeName: e.place_name, lat: e.lat, lng: e.lng, registered: e.attendee_count, coverUrl: e.cover_url },
    sponsors: d.sponsors ?? [], judges, tracks: (d.tracks ?? []).map((t) => ({ name: t.name, prize: t.prize })),
    winners: win.flatMap((p) => ((p.prizes as string[]).length ? (p.prizes as string[]) : ['Winner']).map((a) => ({ projectId: p.id as string, name: p.name as string, prize: prizeName(a) }))),
    projects: projs.map((p) => ({ id: p.id, name: p.name, tagline: p.tagline, url: p.url, builtWith: p.built_with ?? [], team: p.team as { personId: string; name: string }[], prizes: (p.prizes as string[]).map(prizeName) })),
    stats: { projects: total, people: people, registered: e.attendee_count ?? null },
  };
}

/** Hackathons a person has public projects at or judged, by name or Devpost handle. */
export async function hackathonsOfPerson(who: string, personId?: string): Promise<{ person: string; events: { name: string; startsAt: string | null; how: string }[] } | null> {
  const db = sql();
  const w = who.trim().toLowerCase();
  const [p] = personId ? await db`select id, name from people where id = ${personId}` : await db`select id, name from people where not hidden and (lower(name) = ${w} or lower(devpost) = ${w}) order by (devpost is not null) desc limit 1`;
  if (!p) return null;
  const rows = await db`select ev.name, ev.starts_at, ed.kind, ed.evidence from edges ed join events ev on ev.id = ed.dst_id
    where ed.src_id = ${p.id} and ev.kind = 'hackathon' and ev.merged_into is null and ev.name not ilike '%[redacted]%' and not ed.hidden and ed.kind in ('attended', 'role_at', 'hosted') order by ev.starts_at desc nulls last`;
  const by = new Map<string, { name: string; startsAt: string | null; how: string }>();
  for (const r of rows) by.set(r.name, by.get(r.name) ?? { name: r.name, startsAt: r.starts_at ? new Date(r.starts_at).toISOString() : null, how: r.kind === 'role_at' ? 'judged' : r.kind === 'hosted' ? 'hosted' : /^Submitted/.test(r.evidence) ? 'built a project' : 'was there' });
  return { person: p.name, events: [...by.values()] };
}

/** People whose projects list a technology ("react", "Node.js") at city hackathons. */
export async function techUsers(tech: string, limit = 12): Promise<{ tech: string; projects: number; people: { name: string; projects: string[] }[] }> {
  const key = techKey(tech);
  const rows = await sql()`select p.name as project, p.built_with, pe.name as person, ev.name as event from projects p join events ev on ev.id = p.event_id and ev.city and not ev.city_hidden and ev.name not ilike '%[redacted]%'
    left join project_members m on m.project_id = p.id left join people pe on pe.id = m.person_id and not pe.hidden
    where exists (select 1 from unnest(p.built_with) t where regexp_replace(regexp_replace(lower(t), '\\.js$', 'js'), '[^a-z0-9+#]+', '', 'g') = ${key})`;
  const people = new Map<string, Set<string>>(); const projects = new Set<string>();
  for (const r of rows) { projects.add(`${r.event}|${r.project}`); if (r.person) (people.get(r.person) ?? people.set(r.person, new Set()).get(r.person)!).add(`${r.project} (${r.event})`); }
  return { tech, projects: projects.size, people: [...people].sort((a, b) => b[1].size - a[1].size).slice(0, limit).map(([name, s]) => ({ name, projects: [...s].slice(0, 3) })) };
}

/** Who judges the most city hackathons. */
export async function topJudges(limit = 8): Promise<{ name: string; title: string | null; hackathons: number }[]> {
  const rows = await sql()`select pe.name, max(pe.public_role) as role, count(distinct ev.id)::int n from edges ed join people pe on pe.id = ed.src_id join events ev on ev.id = ed.dst_id
    where ed.kind = 'role_at' and ed.evidence like 'Judge at %' and not ed.hidden and not pe.hidden and ev.merged_into is null and ev.kind = 'hackathon' and ev.name not ilike '%[redacted]%' and (ev.city or ev.lat is not null)
    group by pe.id, pe.name order by n desc, pe.name limit ${limit}`;
  return rows.map((r) => ({ name: r.name, title: (r.role as string | null)?.replace(/^Judge:\s*/, '') ?? null, hackathons: r.n }));
}
