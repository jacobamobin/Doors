// Usage: tsx scripts/stan-check.mts [--fix]   Prints what we hold for each Stan hackathon and the Stan company door, and lists what is missing or wrong.
import { listAttendees, sql, buildDoorResponse, loadGraph, createSession } from '../packages/core/src/index';
const db = sql();
const stan = [
  ['SOON Hackathon (May 2026)', 'https://soon-hackathon.devpost.com/'], ['SOON Hackathon Fall 2026', 'https://soon-hackathon-f26.devpost.com/'],
  ['HackAI Toronto @ StanHQ (Dec 2026)', 'https://luma.com/hackaistan'], ['HackAI Toronto (Jun 2025)', 'https://hackai-to.devpost.com/'],
];
const fix = process.argv.includes('--fix');
if (fix) {
  // The Luma row for HackAI is the same event as the Devpost page hackai-toronto: copy the public registered count across.
  const html = await fetch('https://hackai-toronto.devpost.com/', { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/124.0 Safari/537.36' } }).then((x) => x.text()).catch(() => '');
  const m = html.replace(/<[^>]+>/g, ' ').match(/Participants\s*\((\d[\d,]*)\)/);
  if (m) { await db`update events set attendee_count = ${Number(m[1].replace(/,/g, ''))} where url = 'https://luma.com/hackaistan'`; console.log('HackAI registered count set to', m[1]); }
}
for (const [label, url] of stan) {
  const [e] = await db`select e.*, p.name as venue from events e left join places p on p.id = e.place_id where e.merged_into is null and e.url = any(${[url, url.replace(/\/$/, '')]}) order by e.created_at limit 1`;
  if (!e) { console.log(`\n## ${label}: MISSING event row`); continue; }
  const dupes = await db`select url from events where merged_into is null and id <> ${e.id} and (url like ${url.replace(/\/$/, '') + '%'})`;
  const merged = await db`select url from events where merged_into = ${e.id}`;
  const att = await listAttendees(e.id, { limit: 200 });
  const by: Record<string, number> = {}; for (const a of att?.attendees ?? []) by[a.role] = (by[a.role] ?? 0) + 1;
  const posts = await db`select platform, count(*)::int n from event_posts where not hidden and event_id in (select id from events where id = ${e.id} or merged_into = ${e.id}) group by platform`;
  const projects = await db`select count(distinct e2.id)::int n from edges e2 where e2.kind = 'teammate' and e2.source_url like ${'%' + (url.match(/\/\/([^./]+)/)?.[1] ?? 'zzz') + '%'}`;
  console.log(`\n## ${label}\nurl ${e.url} | ${e.starts_at?.toISOString().slice(0, 10)} to ${e.ends_at?.toISOString().slice(0, 10) ?? '?'} | venue ${e.venue ?? e.place_name ?? 'none'} | coords ${e.lat != null}`);
  console.log(`attendees listed ${att?.total} by role`, by, `| public registered count ${e.attendee_count ?? 'unknown'} | merged-in rows ${merged.length} | duplicate rows ${dupes.map((d) => d.url).join(', ') || 'none'}`);
  console.log('posts', Object.fromEntries(posts.map((p) => [p.platform, p.n])), '| teammate edges from its pages', projects[0].n);
  const problems: string[] = [];
  if (!e.starts_at) problems.push('no start date'); if (e.lat == null) problems.push('no coordinates'); if (!by.host && !by.judge) problems.push('no hosts or judges');
  if (!e.attendee_count) problems.push('no public registered count'); if (!posts.length) problems.push('no posts');
  console.log('problems:', problems.join('; ') || 'none');
}
const [st] = await db`select id, name from places where external_id = 'company:stan' or name ilike 'stan%' order by (external_id = 'company:stan') desc limit 1`;
console.log('\n## Stan company door, place', st?.name ?? 'MISSING');
if (st) {
  const sid = await createSession('Jacob Mobin', null, null, true);
  const [pp] = await db`select id from people where lower(devpost) = 'jacobamobin'`;
  await db`update sessions set person_id = ${pp.id}, status = 'building' where id = ${sid}`;
  await db`insert into session_items (session_id, kind, node_id) values (${sid}, 'place', ${st.id}), (${sid}, 'person', ${pp.id}) on conflict do nothing`;
  const jobs = await db`select status, count(*)::int n from jobs where dedupe_key = ${'place_research:' + st.id} group by status`;
  console.log('place_research job', jobs);
  const edges = await db`select e.kind, count(*)::int n from edges e where e.dst_kind = 'place' and e.dst_id = ${st.id} group by 1`; console.log('edges into the Stan place', edges);
  await db`insert into session_items (session_id, kind, node_id) select ${sid}, 'person', e.src_id from edges e where e.dst_kind = 'place' and e.dst_id = ${st.id} and e.src_kind = 'person' on conflict do nothing`;
  await db`insert into session_items (session_id, kind, node_id) select ${sid}, 'person', e.src_id from edges e where e.dst_kind = 'event' and e.kind = 'hosted' and e.dst_id in (select id from events where url = 'https://luma.com/hackaistan') on conflict do nothing`;
  await db`insert into session_items (session_id, kind, node_id) select ${sid}, 'event', id from events where url = 'https://luma.com/hackaistan' on conflict do nothing`;
  const g = await loadGraph(sid, { fresh: true });
  const d = buildDoorResponse(g, { kind: 'place', id: st.id }, false);
  const names = (rs: typeof d.known) => rs.map((r) => `${r.person.name}${r.person.publicRole ? ` [${r.person.publicRole}]` : ''}`);
  console.log('known', names(d.known), '\noneHop', names(d.oneHop), '\noutside', names(d.outside));
}
await db.end();
