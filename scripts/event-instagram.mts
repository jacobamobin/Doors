// Usage: tsx --env-file=.env scripts/event-instagram.mts [--event=<id>] [--from=2026-11-27] [--to=2026-12-07] [--records=400] [--profiles=80] [--dry]
//          [--accounts=soon.hackathon,...]  read only these accounts' posts and reels (co-hosts or sponsors named on the event page or in its posts),
//                                         treated like the organisers' own; without it, the organisers from event_accounts are read
//          [--stored-tags]                 also count accounts tagged, co-authoring or @mentioned in posts already stored for the event as there
// Public Instagram posts about one event, through Bright Data's Instagram datasets (docs.brightdata.com/scrapers/instagram.com.json):
//   Posts gd_lk5ns7kz21pck8jpis discover_by_url (a profile or hashtag page; num_of_posts, start_date, end_date as MM-DD-YYYY),
//   Reels gd_lyclm20il4r5helnj discover_by_url, Profiles gd_l1vikfch901nx3by4 collect_by_url.
// 1. The organisers' own accounts (event_accounts: from the Luma page, the hosts' links and the organiser's site; never guessed), their posts
//    and reels in the window. 2. The event hashtags found in the relevant posts' captions, their public posts in the window.
// 3. Accounts that authored a relevant post, or are tagged / co-authors on an organiser's relevant post, as evidence that THAT ACCOUNT was there.
//    Attached to an existing person only by: the handle already in person_links / people.instagram, or a link in the account's own bio that
//    points at a page we hold for that person (LinkedIn, GitHub, Devpost, X, their site). Otherwise a new person from the Instagram account
//    (display name + handle), attended with the post as the source; a same-name attendee is held as a possible match (a jobs row), never merged.
// Private accounts store nothing. No comments, no follower lists, nothing from images. Every request is in brightdata_ledger.
import sharp from 'sharp';
import { addEdge, brightRows, brightProfile, classifyLink, sql, upsertPerson } from '../packages/core/src/index';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const EVENT = arg('event', '2ea644e0-23f8-49e1-876c-5641d199fbf1');
const FROM = arg('from', '2026-11-27'), TO = arg('to', '2026-12-07');
const MAX_RECORDS = Number(arg('records', '400')), MAX_PROFILES = Number(arg('profiles', '80'));
const DRY = process.argv.includes('--dry');
const EXTRA = arg('accounts', '').split(',').map((h) => h.trim().replace(/^@/, '').toLowerCase()).filter((h) => /^[a-z0-9_.]{1,30}$/.test(h));
const STORED_TAGS = process.argv.includes('--stored-tags');
const db = sql();
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const mdy = (iso: string) => { const [y, m, d] = iso.split('-'); return `${m}-${d}-${y}`; };
const POSTS = 'gd_lk5ns7kz21pck8jpis&type=discover_new&discover_by=url', REELS = 'gd_lyclm20il4r5helnj&type=discover_new&discover_by=url';
const stats = { requests: 0, records: 0, posts: 0, relevant: 0, thumbs: 0, attachedExisting: 0, attachedByBio: 0, created: 0, held: 0, private: 0, notPerson: 0, profileFailed: 0, hashtags: [] as string[], accounts: [] as string[] };
const examples: { personId: string; post: string; how: string }[] = [];

async function ledger(platform: string, url: string, status: string, n = 0) {
  if (DRY) return;
  stats.requests++; stats.records += n;
  await db`insert into brightdata_ledger (platform, url, status, process) values (${platform}, ${url}, ${status}, ${'event-instagram'})`.catch(() => null);
}
const left = () => MAX_RECORDS - stats.records;

// ------------------------------------------------------------------ the event and its organisers
const evs = (await db`select id from events where id = ${EVENT} or merged_into = ${EVENT}`).map((r) => r.id as string);
const organisers = [...new Set((await db`select lower(handle) h from event_accounts where event_id = any(${evs}::uuid[]) and platform = 'instagram' and handle is not null`).map((r) => r.h as string))];
const sources = EXTRA.length ? EXTRA : organisers;
stats.accounts = sources;
log(`event ${EVENT}: ${evs.length} rows, organiser accounts ${organisers.join(', ')}; reading ${sources.join(', ')}`);
// Hosts, co-hosts and sponsors: their posts are the event's own; they are never counted as attendees.
const ORG = new Set([...organisers, ...EXTRA]);

type Post = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const users = (v: unknown): string[] => (Array.isArray(v) ? v : []).map((x) => (typeof x === 'string' ? x : str((x as Record<string, unknown>)?.username ?? (x as Record<string, unknown>)?.user_name))).map((h) => h.replace(/^@/, '').toLowerCase()).filter(Boolean);
const tagsOf = (p: Post) => [...new Set([...(Array.isArray(p.hashtags) ? p.hashtags.map((h) => String(h)) : []), ...(str(p.description ?? p.caption).match(/#[\p{L}\p{N}_]+/gu) ?? [])].map((h) => h.replace(/^#/, '').toLowerCase()))];
const inWindow = (p: Post) => { const d = Date.parse(str(p.date_posted ?? p.timestamp)); return !Number.isNaN(d) && d >= Date.parse(FROM) && d <= Date.parse(TO) + 86_400_000; };
// About this event specifically (a generic #hackathon or 'AI hack' post is not).
const ABOUT = /hackai\s*(toronto|3)|hack\s?ai\b[^\n]{0,60}\b(stan|toronto)|stan[’']?s?\s+hack\s?ai|hack\s?ai\s+(ep\b|episode|hackathon)|stan\s?hq|stanhq|@stanforcreators[^\n]{0,80}hack|@hackaitoronto|@soon\.hackathon/i;

async function discover(query: string, url: string, n: number, label: string): Promise<Post[]> {
  if (left() <= 0) return [];
  const r = DRY ? { rows: [] } : await brightRows(query, [{ url, num_of_posts: Math.min(n, left()), start_date: mdy(FROM), end_date: mdy(TO) }], { timeoutMs: 180_000 });
  if ('reason' in r) { await ledger(label, url, 'failed'); log(`${label} ${url}: ${r.reason}`); return []; }
  const rows = r.rows.filter((x) => !x.error && !x.error_code && str(x.url));
  await ledger(label, url, 'ok', rows.length);
  log(`${label} ${url}: ${rows.length} posts`);
  return rows;
}

// ------------------------------------------------------------------ 1. organisers' posts and reels
const all = new Map<string, Post & { _via: string }>();
for (const h of sources) {
  for (const [q, label] of [[POSTS, 'instagram_posts'], [REELS, 'instagram_reels']] as const) {
    for (const p of await discover(q, `https://www.instagram.com/${h}/`, 25, label)) all.set(str(p.url), { ...p, _via: `organiser:${h}` });
  }
}
const relevant = (p: Post & { _via: string }) => {
  const author = str(p.user_posted).toLowerCase();
  if (!inWindow(p)) return false;
  if (author === 'hackaitoronto') return true;
  // The caption must name the event: tagging Stan alone is not enough (Stan also sponsors runs and hosts office visits).
  return ABOUT.test(str(p.description ?? p.caption)) || tagsOf(p).some((t) => /^(hackaitoronto|hackai3|stanhq|stanhackai)$/.test(t));
};
// ------------------------------------------------------------------ 2. event hashtags from those posts
const tagCount = new Map<string, number>();
for (const p of all.values()) if (relevant(p)) for (const t of tagsOf(p)) if (/hack|stan/.test(t) && t.length <= 40) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
for (const r of await db`select hashtags, coalesce(caption_full, caption, '') c from event_posts where platform = 'instagram' and event_id = any(${evs}::uuid[]) and verdict = 'keep' and posted_at between ${FROM}::date and ${TO}::date + 1`)
  for (const t of tagsOf({ hashtags: r.hashtags, description: r.c })) if (/hack|stan/.test(t) && t.length <= 40) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
stats.hashtags = [...tagCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t]) => t);
log(`event hashtags: ${stats.hashtags.join(', ') || 'none'}`);
for (const t of stats.hashtags) for (const p of await discover(POSTS, `https://www.instagram.com/explore/tags/${t}/`, 40, 'instagram_hashtag')) if (!all.has(str(p.url))) all.set(str(p.url), { ...p, _via: `hashtag:${t}` });

const kept = [...all.values()].filter(relevant);
// Posts already stored for the event and judged about it ('keep'), in the window: their authors were there too (no new request).
const stored = (await db`select url, lower(author_handle) h, coalesce(caption_full, caption, '') c, hashtags from event_posts where platform = 'instagram' and event_id = any(${evs}::uuid[]) and verdict = 'keep'
  and author_handle is not null and posted_at between ${FROM}::date and ${TO}::date + 1`).filter((r) => relevant({ user_posted: r.h, description: r.c, hashtags: r.hashtags, date_posted: new Date(Date.parse(FROM) + 3_600_000).toISOString(), _via: 'stored' }));
stats.relevant = kept.length;
log(`${all.size} posts read, ${kept.length} about the event`);

// ------------------------------------------------------------------ 3. accounts at the event
type Seen = { handle: string; post: string; how: 'authored' | 'tagged' | 'co-author' | 'mentioned' };
const present = new Map<string, Seen>();
for (const p of kept) {
  const author = str(p.user_posted).toLowerCase(), url = str(p.url);
  if (author && !ORG.has(author) && !present.has(author)) present.set(author, { handle: author, post: url, how: 'authored' });
  if (ORG.has(author)) {
    for (const t of users(p.tagged_users)) if (!ORG.has(t) && !present.has(t)) present.set(t, { handle: t, post: url, how: 'tagged' });
    for (const t of users(p.coauthor_producers)) if (!ORG.has(t) && !present.has(t)) present.set(t, { handle: t, post: url, how: 'co-author' });
  }
}
for (const r of stored) if (!ORG.has(r.h as string) && !present.has(r.h as string)) present.set(r.h as string, { handle: r.h as string, post: r.url as string, how: 'authored' });
// Accounts the stored HackAI posts tag, co-author with or @mention (the poster put them at the event; no new request).
if (STORED_TAGS) {
  const KIND = { tag: 'tagged', collab: 'co-author', mention: 'mentioned' } as const;
  for (const r of await db`select distinct on (lower(m.handle)) lower(m.handle) h, m.kind, p.url from post_mentions m join event_posts p on p.id = m.post_id
      where p.platform = 'instagram' and p.event_id = any(${evs}::uuid[]) and p.verdict = 'keep' and m.kind in ('tag', 'collab', 'mention')
        and p.posted_at between ${FROM}::date and ${TO}::date + 1 and p.url = any(${stored.map((r) => r.url as string)})
      order by lower(m.handle), case m.kind when 'collab' then 0 when 'tag' then 1 else 2 end`) {
    const h = r.h as string;
    if (/^[a-z0-9_.]{1,30}$/.test(h) && !ORG.has(h) && !present.has(h)) present.set(h, { handle: h, post: r.url as string, how: KIND[r.kind as keyof typeof KIND] });
  }
}
log(`${present.size} accounts at the event: ${[...present.values()].map((s) => `${s.handle} (${s.how})`).join(", ")}`);

/** The person a handle already belongs to (person_links or people.instagram), or null. */
async function byHandle(h: string): Promise<string | null> {
  const r = await db`select distinct person_id as id from person_links where platform = 'instagram' and lower(handle) = ${h}
    union select id from people where lower(regexp_replace(coalesce(instagram, ''), '^@', '')) = ${h} and not hidden`;
  return r.length === 1 ? (r[0].id as string) : null;
}
/** The person a link in the account's own bio points at (a page we hold for them), or null. */
async function byBio(links: string[]): Promise<{ id: string; link: string } | null> {
  for (const raw of links) {
    const c = classifyLink(raw); if (!c) continue;
    const ids = new Set<string>();
    for (const r of await db`select person_id from person_links where url = ${c.url}`) ids.add(r.person_id as string);
    if (c.platform === 'github' && c.handle) for (const r of await db`select id from people where lower(github) = ${c.handle} and not hidden`) ids.add(r.id as string);
    if (c.platform === 'devpost' && c.handle) for (const r of await db`select id from people where lower(devpost) = ${c.handle} and not hidden`) ids.add(r.id as string);
    if (c.platform === 'linkedin' && c.handle) for (const r of await db`select id from people where lower(linkedin) = ${c.handle} and not hidden`) ids.add(r.id as string);
    if (ids.size === 1) return { id: [...ids][0], link: c.url };
  }
  return null;
}

const personOf = new Map<string, string>();
let profiles = 0;
for (const s of present.values()) {
  const profileUrl = `https://www.instagram.com/${s.handle}/`;
  let id = await byHandle(s.handle), how = 'handle already linked';
  if (id) { stats.attachedExisting++; }
  else {
    if (profiles >= MAX_PROFILES || left() <= 0 || DRY) continue;
    profiles++;
    const r = await brightProfile(profileUrl, { timeoutMs: 90_000 });
    await ledger('instagram', profileUrl, r.status === 'ok' ? 'ok' : /private/.test(r.status === 'blocked' ? r.reason : '') ? 'private' : 'blocked', r.status === 'ok' ? 1 : 0);
    if (r.status !== 'ok') { if (/private/.test(r.reason)) stats.private++; else stats.profileFailed++; continue; }
    const row = r.row;
    if (row.is_private === true) { stats.private++; continue; }
    // A brand, media or community account is not a person: nothing is created for it.
    if (row.is_business_account === true && /media|agency|company|brand|organi[sz]ation|community|school|product|service|news|publisher|business/i.test(str(row.business_category_name ?? row.category_name))) { stats.notPerson++; continue; }
    const links = [str(row.external_url), ...((Array.isArray(row.bio_links) ? row.bio_links : []) as Record<string, unknown>[]).map((b) => str(b?.url))].filter((u) => /^https?:\/\//.test(u));
    const bio = await byBio(links);
    if (bio) { id = bio.id; how = `bio links to ${bio.link}`; stats.attachedByBio++; }
    else {
      const name = (str(row.full_name).trim() || s.handle).slice(0, 120);
      const p = await upsertPerson({ name, instagram: s.handle, headline: str(row.biography).slice(0, 160) || null, confidence: 0.7 }, profileUrl);
      id = p.id; how = 'new person from the Instagram account'; stats.created++;
      // Same name as someone already at the event: held for review, never merged.
      const same = await db`select distinct p.id from people p join edges e on e.src_id = p.id where e.dst_id = any(${evs}::uuid[]) and p.id <> ${id} and not p.hidden and lower(p.name) = lower(${name})`;
      for (const m of same) {
        stats.held++;
        await db`insert into jobs (kind, dedupe_key, payload, status, finished_at) values ('possible_match', ${`possible_match:${id}:${m.id}`},
          ${db.json({ a: id, b: m.id, reason: `same name as an attendee; ${s.handle} on Instagram`, source: s.post } as never)}, 'done', now()) on conflict (dedupe_key) do nothing`.catch(() => null);
      }
    }
    await db`insert into person_links (person_id, platform, handle, url, source) values (${id}, 'instagram', ${s.handle}, ${profileUrl}, ${how === 'new person from the Instagram account' ? profileUrl : how})
      on conflict do nothing`.catch(() => null);
    await db`update people set instagram = coalesce(instagram, ${s.handle}) where id = ${id}`.catch(() => null);
  }
  personOf.set(s.handle, id!);
  await addEdge({ src: { kind: 'person', id: id! }, dst: { kind: 'event', id: EVENT }, kind: 'attended',
    evidence: s.how === 'authored' ? 'Posted from HackAI Toronto (Instagram)' : `${s.how === 'tagged' ? 'Tagged' : s.how === 'co-author' ? 'Co-author' : 'Mentioned'} in a HackAI Toronto post (Instagram)`, sourceUrl: s.post, confidence: s.how === 'mentioned' ? 0.7 : 0.8 });
  if (examples.length < 6) examples.push({ personId: id!, post: s.post, how });
}

// ------------------------------------------------------------------ 4. store the posts (event set), mentions and previews
for (const p of kept) {
  const url = str(p.url), author = str(p.user_posted).toLowerCase();
  const thumb = str(p.thumbnail) || str(Array.isArray(p.photos) ? p.photos[0] : '') || null;
  const [row] = await db`insert into event_posts (event_id, platform, url, author_handle, author_name, caption, caption_full, posted_at, kind, thumb_url, person_id, like_count, comment_count, view_count,
      hashtags, source, post_key, enrich_status, enriched_at, verdict)
    values (${EVENT}, 'instagram', ${url}, ${author || null}, ${str(p.user_posted_name ?? p.profile_name) || null}, ${str(p.description).slice(0, 280) || null}, ${str(p.description) || null},
      ${str(p.date_posted) || null}, ${/reel/.test(url) || str(p.content_type) === 'Video' ? 'reel' : 'post'}, ${thumb}, ${personOf.get(author) ?? null},
      ${typeof p.likes === 'number' ? p.likes : null}, ${typeof p.num_comments === 'number' ? p.num_comments : null}, ${typeof p.video_view_count === 'number' ? p.video_view_count : typeof p.views === 'number' ? p.views : null},
      ${tagsOf(p)}, ${'brightdata:' + p._via}, ${url.replace(/[?#].*$/, '').replace(/\/$/, '').toLowerCase()}, 'ok', now(), 'keep')
    on conflict (url) do update set event_id = coalesce(event_posts.event_id, excluded.event_id), caption_full = coalesce(excluded.caption_full, event_posts.caption_full),
      like_count = coalesce(excluded.like_count, event_posts.like_count), comment_count = coalesce(excluded.comment_count, event_posts.comment_count),
      thumb_url = coalesce(excluded.thumb_url, event_posts.thumb_url), enriched_at = now()
    returning id`;
  stats.posts++;
  const mention = (h: string, kind: string) => db`insert into post_mentions (post_id, handle, platform, kind, person_id, confidence, evidence)
    values (${row.id}, ${h}, 'instagram', ${kind}, ${personOf.get(h) ?? null}, ${personOf.has(h) ? 0.9 : null}, ${'Bright Data Instagram post'}) on conflict do nothing`.catch(() => null);
  if (author) await mention(author, 'author');
  for (const t of users(p.tagged_users)) await mention(t, 'tag');
  for (const t of users(p.coauthor_producers)) await mention(t, 'collab');
  // Preview: the CDN link expires, so a small copy is stored now.
  if (thumb && /^https:\/\//.test(thumb)) {
    try {
      const res = await fetch(thumb, { signal: AbortSignal.timeout(15_000) });
      if (res.ok && (res.headers.get('content-type') ?? '').startsWith('image/')) {
        const raw = Buffer.from(await res.arrayBuffer());
        let q = 62, out = await sharp(raw).rotate().resize({ width: 480, withoutEnlargement: true }).webp({ quality: q }).toBuffer();
        while (out.length > 60_000 && q > 25) { q -= 12; out = await sharp(raw).rotate().resize({ width: 400, withoutEnlargement: true }).webp({ quality: q }).toBuffer(); }
        if (out.length <= 60_000) {
          const meta = await sharp(out).metadata();
          await db`insert into post_thumbs (post_id, mime, bytes, width, source_url) values (${row.id}, 'image/webp', ${out}, ${meta.width ?? null}, ${thumb}) on conflict (post_id) do nothing`;
          stats.thumbs++;
        }
      }
    } catch { /* no preview */ }
  }
}
await db`update events set post_count = (select count(*) from event_posts where event_id = any(${evs}::uuid[]) and not hidden) where id = ${EVENT}`.catch(() => null);
log(JSON.stringify({ ...stats, profilesRead: profiles }));
for (const e of examples) log(`example ${e.personId} ${e.post} (${e.how})`);
process.exit(0);
