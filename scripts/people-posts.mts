// Usage: tsx --env-file=.env scripts/people-posts.mts [--set=priority] [--limit=600] [--minutes=20]
// A person's own recent public posts, found by web search for the exact LinkedIn slug, X handle or Instagram handle that person lists on
// their own Devpost / GitHub page (or in their profile fields). Only posts whose author is that exact handle are kept: never a name match.
// Qwen says which of the person's own events a post is about (then it also shows on that event and counts as presence); a post about
// none of them keeps no event and shows on the person's Posts strip only. Search results are cached; at most 4 posts kept per account.
import { extract, handleFromHit, normalizePostUrl, normHandle, postKey, postTime, stripChrome, z } from '../packages/core/src/index';
import { BudgetSpent, creditsUsed, db, linkMentions, log, priorityIds, qwen, search, Semaphore, snippetMentions, syncPresence, type Hit } from './posts-lib.mts';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const limit = Number(arg('limit', '600')), deadline = Date.now() + Number(arg('minutes', '20')) * 60_000;
const only = process.argv.includes('--set=priority') ? await priorityIds() : null;
const PER_ACCOUNT = 4;

type P = { id: string; name: string; linkedin: string | null; x: string | null; instagram: string | null };
const people = await db<P[]>`
  select p.id, p.name, p.linkedin, p.x, p.instagram from people p
  where not p.hidden and (${only}::uuid[] is null or p.id = any(${only}::uuid[])) and (p.linkedin is not null or p.x is not null or p.instagram is not null)
    and not (p.profiles_read ? 'posts')
  order by (p.linkedin is not null) desc limit ${limit}`;
log(`${people.length} people with a handle to search; credits used ${await creditsUsed()}`);

async function eventsOf(personId: string) {
  return db<{ id: string; name: string; starts_at: Date | null }[]>`
    select distinct on (w.id) w.id, w.name, w.starts_at from edges ed join events e on e.id = ed.dst_id join events w on w.id = coalesce(e.merged_into, e.id)
    where ed.src_id = ${personId} and ed.dst_kind = 'event' and not ed.hidden order by w.id`;
}

/** Index of the person's event each post is about, or -1. */
async function whichEvent(events: { name: string; starts_at: Date | null }[], posts: { text: string; at: string | null }[]): Promise<number[]> {
  if (!events.length || !posts.length) return posts.map(() => -1);
  const evs = [...events].sort((a, b) => +(b.starts_at ?? 0) - +(a.starts_at ?? 0)).slice(0, 15);
  const out = await qwen.run(() => extract(z.object({ results: z.array(z.object({ i: z.number(), event: z.number() })) }),
    `Events this person took part in:\n${evs.map((e, k) => `[${k}] ${e.name} (${e.starts_at?.toISOString().slice(0, 10) ?? 'date unknown'})`).join('\n')}\n` +
    `For each numbered public post by this person, return the index of the event the post is clearly about (it names the event, its hashtag or account), else -1. Return {"results":[{"i":number,"event":number}]}.`,
    posts.map((p, i) => `${i}. posted ${p.at?.slice(0, 10) ?? 'date unknown'}: ${p.text.replace(/\s+/g, ' ').slice(0, 400)}`).join('\n'))).catch(() => null);
  return posts.map((_, i) => {
    const k = out?.results.find((r) => r.i === i)?.event ?? -1;
    return k >= 0 && k < evs.length ? events.indexOf(evs[k]) : -1;
  });
}

const pool = new Semaphore(3);
let searched = 0, added = 0, onEvent = 0, stop = false;
const newIds: string[] = [];
await Promise.all(people.map((p) => pool.run(async () => {
  if (stop || Date.now() > deadline) return;
  const slug = p.linkedin?.toLowerCase() ?? null, x = normHandle(p.x), ig = normHandle(p.instagram);
  const asks: { platform: 'linkedin' | 'x' | 'instagram'; handle: string; q: string }[] = [
    ...(slug ? [{ platform: 'linkedin' as const, handle: slug, q: `site:linkedin.com/posts ${slug}` }] : []),
    ...(x ? [{ platform: 'x' as const, handle: x, q: `site:x.com/${x}/status` }] : []),
    ...(ig ? [{ platform: 'instagram' as const, handle: ig, q: `site:instagram.com "@${ig}"` }] : []),
  ];
  const found: { h: Hit; url: string; platform: string; kind: string; handle: string; at: string | null; caption: string; q: string }[] = [];
  try {
    for (const a of asks) {
      const r = await search(a.q, 10, { tbs: 'qdr:y' });
      searched++;
      let kept = 0;
      for (const h of r.hits) {
        const n = normalizePostUrl(h.url);
        if (!n || n.platform !== a.platform || kept >= PER_ACCOUNT) continue;
        // The author must be exactly this account (LinkedIn's /posts/<slug>_..., X's /<handle>/status, Instagram's "(@handle)").
        const author = n.platform === 'linkedin' ? (/linkedin\.com\/posts\/([^_/]+)_/i.exec(n.url)?.[1]?.toLowerCase() ?? null) : normHandle(handleFromHit(n, h.title, h.snippet));
        if (author !== a.handle) continue;
        kept++;
        found.push({ h, url: n.url, platform: n.platform, kind: n.kind, handle: a.handle, at: postTime(n.platform, n.url), caption: stripChrome([h.title, h.snippet].filter(Boolean).join(' — ')).slice(0, 600), q: a.q });
      }
    }
  } catch (e) {
    if (e instanceof BudgetSpent) { stop = true; log(e.message); return; }
    log('search error', String(e).slice(0, 120)); return;
  }
  const fresh: typeof found = [];
  for (const f of found) {
    const [dup] = await db`select 1 from event_posts where post_key = ${postKey(f.url)} or url = ${f.url} limit 1`;
    if (!dup) fresh.push(f);
  }
  const events = fresh.length ? await eventsOf(p.id) : [];
  const which = await whichEvent(events, fresh.map((f) => ({ text: f.caption, at: f.at })));
  const rows = fresh.map((f, i) => ({
    event_id: which[i] >= 0 ? events[which[i]].id : null, platform: f.platform, url: f.url, author_handle: f.handle, caption: f.caption || null,
    posted_at: f.at, kind: f.kind, hidden: false, verdict: which[i] >= 0 ? 'keep' : 'own', source: `person: ${f.q}`, post_key: postKey(f.url),
  }));
  if (rows.length) {
    const ins = await db<{ id: string; url: string; platform: string; author_handle: string; caption: string | null; author_name: string | null; posted_at: Date | null; enrich_attempts: number }[]>`
      insert into event_posts ${db(rows)} on conflict (url) do nothing returning id, url, platform, author_handle, caption, author_name, posted_at, enrich_attempts`;
    const ms = ins.flatMap((r) => snippetMentions(r as never).map((m) => ({ post_id: r.id, handle: m.handle, platform: r.platform, kind: m.kind })));
    if (ms.length) await db`insert into post_mentions ${db(ms)} on conflict do nothing`;
    newIds.push(...ins.map((r) => r.id));
    added += ins.length; onEvent += rows.filter((r) => r.event_id).length;
  }
  await db`update people set profiles_read = profiles_read || ${db.json({ posts: new Date().toISOString() })} where id = ${p.id}`;
})));
const l = await linkMentions(newIds);
const edges = await syncPresence(newIds);
log(`searched ${searched}, new posts ${added} (${onEvent} about one of their events), mentions linked ${l.linked}, presence +${edges}; credits used ${await creditsUsed()}`);
await db.end();
