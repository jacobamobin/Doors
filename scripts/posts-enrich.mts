// Usage: tsx --env-file=.env scripts/posts-enrich.mts [--limit=150] [--minutes=8] [--relink] [--platform=instagram]
// Reads stored posts' public embed pages (Instagram /embed/captioned/, X / YouTube / TikTok oEmbed, LinkedIn's public post page; no sign-in,
// no media downloads), stores author, full caption, hashtags, likes and the thumbnail URL, writes who is in each post (author, collaborators,
// tagged and @mentioned handles), links handles to people by evidence only, and adds "Posted from X" presence edges.
// Idempotent and resumable: a post is read at most 3 times in total; --relink re-runs linking and presence over every post.
import { BudgetSpent, db, rejudge, enrichOne, linkMentions, log, Paused, saveEnrichment, snippetMentions, state, syncPresence, type PostRow } from './posts-lib.mts';
import { postKey } from '../packages/core/src/index';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const limit = Number(arg('limit', '150')), minutes = Number(arg('minutes', '8')), platform = arg('platform', ''), relink = process.argv.includes('--relink');
const deadline = Date.now() + minutes * 60_000;

// Rows that predate this script get their post key and source once.
const unkeyed = await db<{ id: string; url: string }[]>`select id, url from event_posts where post_key is null`;
for (const r of unkeyed) await db`update event_posts set post_key = ${postKey(r.url)}, source = coalesce(source, 'search') where id = ${r.id}`;

// Visible posts first; the Stan events first; then posts we know least about; then the largest events.
const rows = await db<PostRow[]>`select p.id, p.url, p.platform, p.author_handle, p.author_name, p.caption, p.posted_at, p.enrich_attempts
  from event_posts p left join events e on e.id = p.event_id left join events w on w.id = e.merged_into
  where p.enrich_status is null and p.enrich_attempts < 3 and (${platform} = '' or p.platform = ${platform})
  order by p.hidden, (coalesce(w.name, e.name) ~* '^(HackAI|Hack AI|SOON)') desc,
    (coalesce(w.id, e.id) in (select ed.dst_id from edges ed join people pe on pe.id = ed.src_id where lower(pe.devpost) = 'jacobamobin' and ed.kind = 'attended')) desc, (p.author_handle is null) desc, coalesce(w.attendee_count, e.attendee_count, 0) desc, p.created_at limit ${limit}`;
log(`${rows.length} posts to read${state().igPausedUntil && state().igPausedUntil! > Date.now() ? ` (instagram paused until ${new Date(state().igPausedUntil!).toISOString()})` : ''}`);

const done: string[] = [];
const counts: Record<string, number> = {};
let igPaused = false;
let i = 0;
async function worker() {
  while (i < rows.length && Date.now() < deadline) {
    const p = rows[i++];
    if (p.platform === 'instagram' && igPaused) continue;
    try {
      const r = await enrichOne(p);
      await saveEnrichment(p, r);
      counts[`${p.platform}:${r.status}`] = (counts[`${p.platform}:${r.status}`] ?? 0) + 1;
      done.push(p.id);
    } catch (e) {
      if (e instanceof BudgetSpent) { if (p.platform === 'instagram') igPaused = true; log(String(e.message)); continue; }
      if (e instanceof Paused) { if (p.platform === 'instagram') igPaused = true; log(String(e.message)); continue; }
      counts[`${p.platform}:error`] = (counts[`${p.platform}:error`] ?? 0) + 1;
      await db`update event_posts set enrich_attempts = enrich_attempts + 1, enrich_status = case when enrich_attempts + 1 >= 3 then 'error' else null end where id = ${p.id}`;
      log('error', p.url, String(e).slice(0, 160));
    }
    if (done.length % 25 === 0 && done.length) log(`read ${done.length}/${rows.length}`, JSON.stringify(counts));
  }
}
await Promise.all([worker(), worker(), worker(), worker()]);
log('read', JSON.stringify(counts));

// Posts no enrichment could add to still get their search-snippet author and mentions.
const bare = await db<PostRow[]>`select id, url, platform, author_handle, author_name, caption, posted_at, enrich_attempts from event_posts p
  where not exists (select 1 from post_mentions m where m.post_id = p.id) and (author_handle is not null or caption like '%@%')`;
for (const p of bare) {
  const ms = snippetMentions(p);
  if (ms.length) await db`insert into post_mentions ${db(ms.map((m) => ({ post_id: p.id, handle: m.handle, platform: p.platform, kind: m.kind })))} on conflict do nothing`;
}

// Posts discovery judged on a search snippet are judged again on their full caption.
const rj = await rejudge(done);
if (Object.keys(rj).length) log('re-judged on the full caption', JSON.stringify(rj));
const ids = relink ? (await db<{ id: string }[]>`select id from event_posts`).map((r) => r.id) : [...done, ...bare.map((b) => b.id)];
const l = await linkMentions(ids);
const edges = await syncPresence(ids);
await db`update events e set post_count = (select count(*) from event_posts p where (p.event_id = e.id or p.event_id in (select id from events m where m.merged_into = e.id)) and not p.hidden)
  where e.id in (select coalesce(ev.merged_into, ev.id) from event_posts p join events ev on ev.id = p.event_id where p.id = any(${ids}::uuid[]))`;
log(`linked ${l.linked} mentions to people, ${l.orgs} to organiser accounts, ${edges} new presence edges (over ${ids.length} posts)`);
const [t] = await db`select count(*)::int as posts, count(*) filter (where enrich_status = 'ok')::int as ok, count(*) filter (where enrich_status is null and enrich_attempts < 3)::int as todo,
  (select count(*)::int from post_mentions) as mentions, (select count(*)::int from post_mentions where person_id is not null) as linked from event_posts`;
log('totals', JSON.stringify(t));
await db.end();
