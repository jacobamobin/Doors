// Usage: tsx scripts/merge-url-dupes.mts [--dry]   Events whose URLs differ only by a trailing slash, host case, query or fragment are one event: soft-merge them (merged_into).
import { forgetGraphs, mergeEvents, normEventUrl, sql } from '../packages/core/src/index';
const dry = process.argv.includes('--dry');
const db = sql();
const rows = await db<{ id: string; name: string; url: string; city: boolean; edges: number; items: number }[]>`select e.id, e.name, e.url, e.city,
  (select count(*)::int from edges d where d.src_id = e.id or d.dst_id = e.id) as edges, (select count(*)::int from session_items i where i.node_id = e.id) as items
  from events e where e.merged_into is null`;
const groups = new Map<string, typeof rows>();
for (const r of rows) (groups.get(normEventUrl(r.url)) ?? groups.set(normEventUrl(r.url), []).get(normEventUrl(r.url))!).push(r);
let merged = 0; const names: string[] = [];
for (const [norm, g] of groups) {
  if (g.length < 2) continue;
  // The row sessions already point at wins, then the one with more edges.
  const win = [...g].sort((a, b) => b.items - a.items || b.edges - a.edges || Number(b.city) - Number(a.city))[0];
  names.push(win.name);
  for (const l of g) {
    if (l.id === win.id) continue;
    merged++;
    if (dry) continue;
    await mergeEvents(l.id, win.id);
    await db`update events w set city = w.city or l.city, event_details = coalesce(w.event_details, l.event_details), attendee_count = coalesce(w.attendee_count, l.attendee_count),
      cover_url = coalesce(w.cover_url, l.cover_url), source = coalesce(w.source, l.source), place_name = coalesce(w.place_name, l.place_name), hosts = case when jsonb_array_length(coalesce(w.hosts, '[]')) = 0 then l.hosts else w.hosts end,
      tags = (select coalesce(array_agg(distinct t), '{}') from unnest(coalesce(w.tags, '{}') || coalesce(l.tags, '{}')) t), city_hidden = w.city_hidden and l.city_hidden
      from events l where w.id = ${win.id} and l.id = ${l.id}`;
    await db`update events set url = ${norm + '#dup-' + l.id.slice(0, 8)} where id = ${l.id}`; // frees the clean URL so later upserts hit the winner
    await db`update projects set event_id = ${win.id} where event_id = ${l.id} and not exists (select 1 from projects p where p.event_id = ${win.id} and p.slug = projects.slug)`;
  }
  if (!dry) await db`update events set url = ${norm} where id = ${win.id} and url <> ${norm}`;
}
if (!dry) forgetGraphs();
console.log({ groups: [...groups.values()].filter((g) => g.length > 1).length, merged, examples: names.slice(0, 20) });
process.exit(0);
