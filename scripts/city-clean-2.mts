// Usage: tsx scripts/city-clean-2.mts [--dry]   QA round 7 clean-up, re-runnable, nothing deleted (city_hidden / event_posts.hidden only).
// 1. The city is Toronto: beyond 45 km only hackathons stay (Waterloo region included). 2. Hackathon tag: Devpost or hack/hackathon/hacks in the title, not "hacknight".
// 3. Hide titles that say old / do not use / test / cancelled. 4. Unhide real hackathons the old location rule hid. 5. Hide duplicate posts per event.
import { areaOf, dedupePosts, isHackathon, isJunkTitle, keepArea, sql, wrongCity } from '../packages/core/src/index';
const dry = process.argv.includes('--dry');
const db = sql();
const count = async () => {
  const rows = await db<{ lat: number | null; lng: number | null; name: string; source: string | null }[]>`select lat, lng, name, source from events where city and not city_hidden and merged_into is null`;
  const by: Record<string, number> = {}; let hacks = 0;
  for (const r of rows) { const a = areaOf(r.lat, r.lng) ?? (r.lat == null ? 'no coordinates' : 'Toronto'); by[a] = (by[a] ?? 0) + 1; if (isHackathon(r.name, r.source)) hacks++; }
  return { visible: rows.length, hackathons: hacks, by };
};
console.log('before', await count());
const all = await db<{ id: string; name: string; source: string | null; lat: number | null; lng: number | null; place_name: string | null; city_hidden: boolean; tags: string[]; starts_at: Date | null }[]>`select id, name, source, lat, lng, place_name, city_hidden, tags, starts_at from events where city and merged_into is null`;
const visibleStems = new Set(all.filter((r) => !r.city_hidden).map((r) => r.name.toLowerCase().replace(/\b(20\d\d|v\d+|x+i*v*)\b/g, '').replace(/[^a-z]+/g, '')));
const hide: string[] = [], unhide: { id: string; name: string }[] = [], retag: { id: string; tags: string[] }[] = [];
const NOT_A_PLACE = /\b(tba|tbd|tbc|online|virtual|remote)\b/i;
for (const r of all) {
  const hack = isHackathon(r.name, r.source);
  const tags = r.tags ?? [];
  if (hack !== tags.includes('hackathon')) retag.push({ id: r.id, tags: hack ? ['hackathon', ...tags] : tags.filter((t) => t !== 'hackathon') });
  if (r.city_hidden) {
    // A real hackathon, inside the area, not junk, not another city, with a real place, and no visible row already covering it.
    const stem = r.name.toLowerCase().replace(/\b(20\d\d|v\d+|x+i*v*)\b/g, '').replace(/[^a-z]+/g, '');
    if (hack && r.lat != null && keepArea(r.lat, r.lng!, true) && !isJunkTitle(r.name) && !wrongCity(r.name, r.place_name) && r.place_name && !NOT_A_PLACE.test(r.place_name) && !visibleStems.has(stem)
      && !/^qhacks/i.test(r.name) /* Queen's is in Kingston; the stored coordinates are wrong */ && !/^communihacks$/i.test(r.name)) unhide.push({ id: r.id, name: `${r.name} (${r.source}, ${areaOf(r.lat, r.lng) ?? 'Toronto'})` });
    continue;
  }
  if (isJunkTitle(r.name)) { hide.push(r.id); continue; }
  if (r.lat != null && !keepArea(r.lat, r.lng!, hack)) hide.push(r.id);
}
console.log('hide', hide.length, 'unhide', unhide.length, unhide.map((u) => u.name), 'retag', retag.length);
if (!dry) {
  if (hide.length) await db`update events set city_hidden = true where id = any(${hide}::uuid[])`;
  if (unhide.length) await db`update events set city_hidden = false where id = any(${unhide.map((u) => u.id)}::uuid[])`;
  for (const t of retag) await db`update events set tags = ${t.tags} where id = ${t.id}`;
}
// Junk titles on rows that are already hidden stay hidden. Now the posts.
const posts = await db<{ id: string; ev: string; url: string; author: string | null; caption: string | null; person_id: string | null }[]>`
  select p.id, coalesce(e.merged_into, e.id) as ev, p.url, coalesce(p.author_handle, p.author_name) as author, p.caption, p.person_id
  from event_posts p join events e on e.id = p.event_id where not p.hidden order by (p.person_id is not null) desc, p.posted_at asc nulls last, p.created_at asc`;
const byEv = new Map<string, typeof posts>(); for (const p of posts) (byEv.get(p.ev) ?? byEv.set(p.ev, []).get(p.ev)!).push(p);
const dropIds: string[] = []; const touched = new Set<string>();
for (const [ev, rows] of byEv) { const { drop } = dedupePosts(rows); if (drop.length) { touched.add(ev); dropIds.push(...drop.map((d) => d.id)); } }
console.log('duplicate posts to hide', dropIds.length, 'on events', touched.size);
if (!dry && dropIds.length) {
  await db`update event_posts set hidden = true where id = any(${dropIds}::uuid[])`;
  await db`update events e set post_count = (select count(*) from event_posts p where (p.event_id = e.id or p.event_id in (select id from events m where m.merged_into = e.id)) and not p.hidden) where e.id = any(${[...touched]}::uuid[])`;
}
if (!dry) console.log('after', await count());
process.exit(0);
