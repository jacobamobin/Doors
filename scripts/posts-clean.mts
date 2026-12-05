// Usage: tsx scripts/posts-clean.mts   Relevance pass over stored posts: strips page chrome, drops empty captions, asks Qwen whether each post is about that
// specific event edition, moves posts about an earlier edition to that edition's event when it exists, and hides the rest (never deletes).
// Also merges the duplicate "Hack AI x Stan" row and refreshes events.post_count (visible posts only).
import { judgePosts, mergeEvents, postTime, sql, stripChrome } from '../packages/core/src/index';
const db = sql();
const dupe = await db`select id, url from events where merged_into is null and url in ('https://hackai-toronto.devpost.com', 'https://hackai-toronto.devpost.com/')`;
const luma = (await db`select id from events where url = 'https://luma.com/hackaistan'`)[0]?.id as string | undefined;
if (luma) for (const d of dupe) { await mergeEvents(d.id as string, luma); console.log('merged duplicate', d.url, 'into the Luma HackAI row'); }

const rows = await db`select p.id, p.platform, p.url, p.caption, p.posted_at, p.event_id, e.name, e.starts_at, e.hosts from event_posts p join events e on e.id = p.event_id where not p.hidden order by p.event_id`;
let hidden = 0, moved = 0, kept = 0, emptied = 0;
const byEvent = new Map<string, typeof rows>();
for (const r of rows) byEvent.set(r.event_id, [...(byEvent.get(r.event_id) ?? []), r]);
const hide = async (id: string) => { await db`update event_posts set hidden = true where id = ${id}`; hidden++; };
for (const [eventId, posts] of byEvent) {
  const ev = posts[0];
  const todo: { i: number; platform: string; caption: string; url: string; postedAt: string | null; id: string; at: string | null }[] = [];
  for (const [i, p] of posts.entries()) {
    const caption = stripChrome(String(p.caption ?? ''));
    const at = p.posted_at ? new Date(p.posted_at).toISOString() : postTime(p.platform, p.url);
    await db`update event_posts set caption = ${caption || null}, posted_at = coalesce(posted_at, ${at}) where id = ${p.id}`;
    if (caption.length < 20) { await hide(p.id); emptied++; continue; }
    todo.push({ i, platform: p.platform, caption, url: p.url, postedAt: at, id: p.id, at });
  }
  for (let k = 0; k < todo.length; k += 8) {
    const batch = todo.slice(k, k + 8);
    const verdicts = await judgePosts({ name: ev.name, startsAt: ev.starts_at ? new Date(ev.starts_at).toISOString() : null, hosts: ((ev.hosts ?? []) as { name: string }[]).map((h) => h.name) }, batch).catch(() => batch.map(() => ({ verdict: 'drop' as const })));
    for (const [n, b] of batch.entries()) {
      let v = verdicts[n].verdict;
      // A post made long before this edition started is about an earlier one, whatever the caption says.
      if (v === 'keep' && b.at && ev.starts_at && Date.parse(b.at) < Date.parse(ev.starts_at) - 60 * 86400_000) v = 'earlier';
      if (v === 'keep') { kept++; continue; }
      if (v === 'earlier' && b.at) {
        const [sib] = await db`select id from events where merged_into is null and id <> ${eventId} and left(regexp_replace(lower(name), '[^a-z0-9]', '', 'g'), 6) = left(regexp_replace(lower(${ev.name}), '[^a-z0-9]', '', 'g'), 6)
          and starts_at is not null and abs(extract(epoch from starts_at - ${b.at}::timestamptz)) < 60 * 86400 order by abs(extract(epoch from starts_at - ${b.at}::timestamptz)) limit 1`;
        if (sib) { await db`update event_posts set event_id = ${sib.id} where id = ${b.id}`; moved++; continue; }
      }
      await hide(b.id);
    }
  }
}
await db`update events e set post_count = (select count(*) from event_posts p where p.event_id = e.id and not p.hidden) where exists (select 1 from event_posts p where p.event_id = e.id)`;
console.log(`kept ${kept}, moved to an earlier edition ${moved}, hidden ${hidden} (empty after chrome strip ${emptied})`);
console.log(await db`select e.name, count(*)::int n from event_posts p join events e on e.id = p.event_id where not p.hidden group by e.name order by n desc`);
console.log(await db`select platform, count(*)::int n from event_posts where not hidden group by platform order by n desc`);
await db.end();
