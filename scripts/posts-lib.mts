// Shared by scripts/posts-enrich.mts and scripts/posts-discover.mts.
// Public pages only, no sign-in anywhere, no media downloads, nothing about faces: posts are tied to people through handles in text and tags.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {
  addEdge, extractHashtags, extractMentions, fetchPage, handlesInPage, instagramEmbedUrl, isPostPresence, matchHandle, MIN_CONFIDENCE, normHandle,
  normalizePostUrl, parseInstagramEmbed, parseInstagramMarkdown, parseLinkedInPost, parseTikTokOembed, parseXOembed, parseYouTubeOembed, postTime, presenceOf, sql,
  type EnrichResult, type HandleCandidate, type Mention, type SocialPlatform,
} from '../packages/core/src/index';

export const db = sql();
const ROOT = new URL('../.cache/social/', import.meta.url);
mkdirSync(ROOT, { recursive: true });
const STATE = new URL('state.json', ROOT);
type State = { igPausedUntil?: number; igBlocks?: number; igFirecrawl?: boolean; liPausedUntil?: number };
export const state = (): State => { try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch { return {}; } };
export const saveState = (s: State) => writeFileSync(STATE, JSON.stringify(s));
export const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 20);

const BROWSER = {
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.9',
};

export class Semaphore {
  private q: (() => void)[] = []; private n = 0;
  constructor(private max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.n >= this.max) await new Promise<void>((r) => this.q.push(r));
    this.n++;
    try { return await fn(); } finally { this.n--; this.q.shift()?.(); }
  }
}
/** At most 6 Qwen requests in flight from these scripts. */
export const qwen = new Semaphore(6);

/**
 * The demo's priority people: everyone in Jacob Mobin's graph, everyone at the three Stan events, and the judges and teams of
 * Hack the Valley X and UofTHacks 13 (any visible edge to those events, including merged rows).
 */
export async function priorityIds(): Promise<string[]> {
  const rows = await db<{ id: string }[]>`
    with jacob as (select distinct i.node_id as id from session_items i join sessions s on s.id = i.session_id join people p on p.id = s.person_id
        where lower(p.devpost) = 'jacobamobin' and not s.test and i.kind = 'person'),
      evs as (select id from events where rtrim(url, '/') in ('https://luma.com/hackaistan', 'https://soon-hackathon.devpost.com', 'https://soon-hackathon-f26.devpost.com',
          'https://hackai-to.devpost.com', 'https://hackai-toronto.devpost.com') or name ~* '^(hack the valley x|uofthacks 13)\s*$'),
      ev2 as (select id from events where id in (select id from evs) or merged_into in (select id from evs)),
      att as (select distinct src_id as id from edges where src_kind = 'person' and dst_id in (select id from ev2) and not hidden)
    select p.id from people p where not p.hidden and p.id in (select id from jacob union select id from att)`;
  return rows.map((r) => r.id);
}

// ---------------------------------------------------------------- Firecrawl: counted against a hard cap, every search cached

export const FIRECRAWL_CAP = Number(process.env.SOCIAL_FIRECRAWL_CAP ?? 30000);
export async function creditsUsed(): Promise<number> {
  const [r] = await db`select coalesce(sum(credits), 0)::int as n from firecrawl_ledger`;
  return r.n as number;
}
export class BudgetSpent extends Error {}
/** Shares of the cap agreed with the coordinator: 30,000 in all: ~12,000 for Instagram post scrapes, ~8,000 for search, ~6,000 for LinkedIn profiles, the rest in reserve. */
export const SEARCH_CAP = Number(process.env.SOCIAL_SEARCH_CAP ?? 8000);
async function spend(kind: string, ref: string, credits: number) {
  await db`insert into firecrawl_ledger (kind, ref, credits) values (${kind}, ${ref.slice(0, 300)}, ${credits})`;
}
async function reserve(n: number) {
  if ((await creditsUsed()) + n > FIRECRAWL_CAP) throw new BudgetSpent(`Firecrawl cap of ${FIRECRAWL_CAP} credits reached`);
}

export interface Hit { url: string; title: string; snippet: string }
/** Firecrawl search, cached forever per query (the same query is never paid for twice). */
export async function search(query: string, limit = 10, o: { tbs?: string; bucket?: string } = {}): Promise<{ hits: Hit[]; cached: boolean }> {
  // A time-limited search (tbs, e.g. qdr:d for the past day) is cached per bucket, so a live refresh re-asks once per bucket.
  const key = o.tbs || o.bucket ? `${query} |${o.tbs ?? ''}|${o.bucket ?? ''}` : query;
  const [c] = await db`select results from search_cache where query = ${key}`;
  if (c) return { hits: c.results as Hit[], cached: true };
  const [u] = await db`select coalesce(sum(credits), 0)::int as n from firecrawl_ledger where kind = 'search'`;
  if ((u.n as number) + 2 > SEARCH_CAP) throw new BudgetSpent(`search share of ${SEARCH_CAP} credits reached`);
  await reserve(2);
  const res = await fetch('https://api.firecrawl.dev/v2/search', {
    method: 'POST', headers: { authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, limit, ...(o.tbs ? { tbs: o.tbs } : {}) }), signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Firecrawl search HTTP ${res.status}`);
  const j = (await res.json()) as { creditsUsed?: number; data?: { web?: { url: string; title?: string; description?: string }[] } };
  await spend('search', key, j.creditsUsed ?? 2);
  const hits = (j.data?.web ?? []).map((r) => ({ url: r.url, title: r.title ?? '', snippet: r.description ?? '' }));
  await db`insert into search_cache (query, results) values (${key}, ${db.json(hits as never)}) on conflict (query) do update set results = excluded.results, fetched_at = now()`;
  return { hits, cached: false };
}

/** Instagram enrichment through the hosted scraper costs 10 credits a post, so it has its own share of the cap. */
export const IG_SCRAPE_CAP = Number(process.env.SOCIAL_IG_SCRAPE_CAP ?? 12000);
export async function igScrapeCredits(): Promise<number> {
  const [r] = await db`select coalesce(sum(credits), 0)::int as n from firecrawl_ledger where kind = 'scrape'`;
  return r.n as number;
}
/**
 * Hosted scrape of an Instagram post page (Firecrawl refuses /embed/ URLs; the post page returns author, caption, date, likes and comments
 * as markdown). Only used because Instagram serves this machine the client-only app shell. Cached on disk; never the media.
 */
async function firecrawlInstagram(postUrl: string): Promise<string> {
  const f = new URL(`fc-${sha(postUrl)}.md`, ROOT);
  if (existsSync(f)) return readFileSync(f, 'utf8');
  if ((await igScrapeCredits()) + 10 > IG_SCRAPE_CAP) throw new BudgetSpent(`Instagram scrape share of ${IG_SCRAPE_CAP} credits reached`);
  await reserve(10);
  const res = await fetch('https://api.firecrawl.dev/v2/scrape', {
    method: 'POST', headers: { authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ url: postUrl, formats: ['markdown'] }), signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) { const t = await res.text(); throw new Error(`Firecrawl scrape HTTP ${res.status} ${t.slice(0, 120)}`); }
  const j = (await res.json()) as { data?: { markdown?: string; metadata?: { creditsUsed?: number } } };
  await spend('scrape', postUrl, j.data?.metadata?.creditsUsed ?? 10);
  const md = j.data?.markdown ?? '';
  writeFileSync(f, md);
  return md;
}

// ---------------------------------------------------------------- polite plain fetch per host

const ig = new Semaphore(2), li = new Semaphore(1), other = new Semaphore(3);
export class Paused extends Error {}
/** Instagram: at most 2 in flight, 1.2-3 s of jitter before each request, and a 10-minute stop on 429 or a login wall. */
async function igFetch(url: string): Promise<{ status: number; html: string }> {
  return ig.run(async () => {
    const s = state();
    if ((s.igPausedUntil ?? 0) > Date.now()) throw new Paused(`instagram paused until ${new Date(s.igPausedUntil!).toISOString()}`);
    await sleep(1200 + Math.random() * 1800);
    // A plain request with a browser User-Agent only: nothing that imitates a signed-in or embedded browser.
    const res = await fetch(url, { headers: { 'user-agent': BROWSER['user-agent'] }, signal: AbortSignal.timeout(25_000) });
    return { status: res.status, html: res.status === 200 ? await res.text() : '' };
  });
}
function pauseInstagram(why: string) {
  const s = state();
  if ((s.igPausedUntil ?? 0) > Date.now()) return; // already paused by a request that was in flight at the same time
  s.igPausedUntil = Date.now() + 10 * 60_000;
  s.igBlocks = (s.igBlocks ?? 0) + 1;
  // Blocked twice in a row: Instagram blocks this machine, so use the hosted scraper for embed pages from now on.
  if (s.igBlocks >= 2) s.igFirecrawl = true;
  saveState(s);
  log(`instagram: ${why}; pausing 10 minutes (blocks so far ${s.igBlocks}${s.igFirecrawl ? ', switching to hosted scrape' : ''})`);
}
const cacheFile = (url: string) => new URL(`${sha(url)}.txt`, ROOT);
/** The embed page body without scripts, plus the embedded JSON: enough to parse again, small enough to keep. */
const trimIg = (html: string) => {
  const ctx = html.match(/"contextJSON":"(?:[^"\\]|\\.)*"/)?.[0] ?? '';
  const body = html.slice(Math.max(0, html.indexOf('<body')), html.lastIndexOf('</body>') + 7).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/\s(?:srcset)="[^"]*"/g, '');
  return `<html><head><title>${html.match(/<title>([^<]*)/)?.[1] ?? ''}</title></head>${body}<script>{${ctx}}</script></html>`;
};

export interface PostRow { id: string; url: string; platform: string; author_handle: string | null; author_name: string | null; caption: string | null; posted_at: Date | null; enrich_attempts: number }

/** Reads one post's public embed / oEmbed. Throws Paused when the host asked us to stop. */
export async function enrichOne(p: PostRow): Promise<EnrichResult> {
  const cf = cacheFile(p.url);
  if (p.platform === 'instagram') {
    const eu = instagramEmbedUrl(p.url);
    if (!eu) return { status: 'gone' };
    if (existsSync(cf)) return parseInstagramEmbed(readFileSync(cf, 'utf8'));
    if (state().igFirecrawl) {
      const n = normalizePostUrl(p.url);
      return parseInstagramMarkdown(await firecrawlInstagram(n?.url ?? p.url));
    }
    let html: string;
    {
      const r = await igFetch(eu);
      if (r.status === 429) { pauseInstagram('HTTP 429'); throw new Paused('instagram 429'); }
      if (r.status === 404) return { status: 'gone' };
      if (r.status !== 200) return { status: 'blocked', reason: `HTTP ${r.status}` };
      html = r.html;
    }
    const out = parseInstagramEmbed(html);
    if (out.status === 'blocked') {
      if (!state().igFirecrawl) { pauseInstagram(out.reason); throw new Paused(out.reason); }
      return out;
    }
    const s = state(); if (s.igBlocks) { s.igBlocks = 0; saveState(s); }
    writeFileSync(cf, trimIg(html));
    return out;
  }
  const getJson = async (u: string) => {
    if (existsSync(cf)) return JSON.parse(readFileSync(cf, 'utf8'));
    const res = await other.run(async () => { await sleep(400 + Math.random() * 600); return fetch(u, { headers: BROWSER, signal: AbortSignal.timeout(20_000) }); });
    if (res.status === 404 || res.status === 403 || res.status === 401 || res.status === 400) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${u}`);
    const j = await res.json();
    writeFileSync(cf, JSON.stringify(j));
    return j;
  };
  if (p.platform === 'x') {
    const j = await getJson(`https://publish.twitter.com/oembed?omit_script=1&dnt=1&url=${encodeURIComponent(p.url)}`);
    return j ? parseXOembed(j) : { status: 'gone' };
  }
  if (p.platform === 'youtube') {
    const j = await getJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(p.url)}`);
    return j ? parseYouTubeOembed(j) : { status: 'gone' };
  }
  if (p.platform === 'tiktok') {
    const j = await getJson(`https://www.tiktok.com/oembed?url=${encodeURIComponent(p.url)}`);
    return j ? parseTikTokOembed(j) : { status: 'gone' };
  }
  if (p.platform === 'linkedin') {
    if (existsSync(cf)) return parseLinkedInPost(readFileSync(cf, 'utf8'), p.url);
    return li.run(async () => {
      const s = state();
      if ((s.liPausedUntil ?? 0) > Date.now()) throw new Paused('linkedin paused');
      await sleep(2500 + Math.random() * 2500);
      const res = await fetch(p.url, { headers: BROWSER, signal: AbortSignal.timeout(25_000) });
      if (res.status === 999 || res.status === 429) { s.liPausedUntil = Date.now() + 10 * 60_000; saveState(s); throw new Paused(`linkedin ${res.status}`); }
      if (res.status === 404 || res.status === 410) return { status: 'gone' } as const;
      if (!res.ok) return { status: 'blocked', reason: `HTTP ${res.status}` } as const;
      const html = await res.text();
      const out = parseLinkedInPost(html, p.url);
      if (out.status === 'ok') {
        const ld = html.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g)?.join('') ?? '';
        const body = html.match(/<p[^>]*main-feed-activity-card__commentary[\s\S]*?<\/p>/)?.[0] ?? '';
        writeFileSync(cf, ld + body);
      }
      return out;
    });
  }
  return { status: 'gone' };
}

/** Stores one enrichment result and rewrites the post's mention rows (links are made by linkMentions). */
export async function saveEnrichment(p: PostRow, r: EnrichResult) {
  const attempts = p.enrich_attempts + 1;
  if (r.status !== 'ok') {
    // A post we cannot read keeps its search-snippet author and mentions.
    await db`update event_posts set enrich_status = ${r.status === 'gone' ? 'gone' : attempts >= 3 ? 'blocked' : null}, enrich_attempts = ${attempts},
      enriched_at = case when ${r.status === 'gone' || attempts >= 3} then now() else enriched_at end where id = ${p.id}`;
    await writeMentions(p, snippetMentions(p));
    return;
  }
  const d = r.data;
  // Instagram, X and TikTok ids carry the exact creation time; the scraped date is only a day.
  const at = postTime(p.platform, p.url) ?? d.postedAt ?? (p.posted_at ? new Date(p.posted_at).toISOString() : null);
  await db`update event_posts set author_handle = coalesce(${d.author}, author_handle), author_name = coalesce(${d.authorName}, author_name),
    caption_full = coalesce(${d.caption}, caption_full), hashtags = ${d.hashtags.length ? d.hashtags : extractHashtags(p.caption)}, like_count = ${d.likeCount},
    comment_count = ${d.commentCount}, thumb_url = coalesce(${d.thumbUrl}, thumb_url), posted_at = coalesce(${at}::timestamptz, posted_at),
    enriched_at = now(), enrich_status = 'ok', enrich_attempts = ${attempts} where id = ${p.id}`;
  await writeMentions(p, d.mentions);
}

export function snippetMentions(p: PostRow): Mention[] {
  const author = normHandle(p.author_handle);
  const out: Mention[] = author ? [{ handle: author, kind: 'author' }] : [];
  for (const h of extractMentions(p.caption)) if (h !== author) out.push({ handle: h, kind: 'mention' });
  return out;
}

async function writeMentions(p: PostRow, ms: Mention[]) {
  await db`delete from post_mentions where post_id = ${p.id}`;
  if (!ms.length) return;
  const rows = ms.map((m) => ({ post_id: p.id, handle: m.handle, platform: p.platform, kind: m.kind }));
  await db`insert into post_mentions ${db(rows)} on conflict (post_id, handle, kind) do nothing`;
}

// ---------------------------------------------------------------- handle -> person, and organiser accounts

type Index = Map<string, HandleCandidate[]>;
let index: Index | null = null;
/**
 * Every visible person who could own a handle, keyed by every handle-like string we hold for them: their own Instagram / X profile fields,
 * their Devpost and GitHub usernames, and the social handles linked from their own Devpost, GitHub, personal-site and Linktree pages.
 * A handle found on more than two people's pages is page chrome (e.g. Devpost's own account) and is ignored.
 */
export async function handleIndex(): Promise<Index> {
  if (index) return index;
  const people = await db<{ id: string; name: string; devpost: string | null; github: string | null; instagram: string | null; x: string | null }[]>`
    select id, name, devpost, github, instagram, x from people where not hidden and (devpost is not null or github is not null or instagram is not null or x is not null or linkedin is not null)`;
  const pages: { person_id: string; url: string; plat: string; h: string }[] = await db<{ person_id: string; url: string; plat: string; h: string }[]>`
    with pg as (
      select p.id as person_id, s.url, s.html from people p join sources s on s.url in ('https://devpost.com/' || p.devpost, 'https://api.github.com/users/' || p.github, p.site)
      where not p.hidden and (p.devpost is not null or p.github is not null or p.site is not null))
    select person_id, url, m[1] as plat, m[2] as h from pg, regexp_matches(pg.html, '(instagram\\.com/|(?:twitter|x)\\.com/|tiktok\\.com/@|linkedin\\.com/in/|youtube\\.com/@|"twitter_username":\\s*")([A-Za-z0-9._-]{2,60})', 'g') m`;
  const linked = new Map<string, { platform: SocialPlatform; handle: string; source: string }[]>();
  // Links people list on their own Devpost / GitHub pages (scripts/profiles-harvest.mts).
  const pl = await db<{ person_id: string; platform: string; handle: string; source: string }[]>`
    select l.person_id, l.platform, l.handle, l.source from person_links l join people p on p.id = l.person_id
    where not p.hidden and l.handle is not null and l.platform in ('instagram', 'x', 'tiktok', 'linkedin', 'youtube')`;
  for (const r of pl) pages.push({ person_id: r.person_id, url: `https://${r.source}`, plat: `${r.platform === 'x' ? 'x.com/' : r.platform === 'linkedin' ? 'linkedin.com/in/' : r.platform === 'tiktok' ? 'tiktok.com/@' : r.platform === 'youtube' ? 'youtube.com/@' : 'instagram.com/'}`, h: r.handle });
  const owners = new Map<string, Set<string>>();
  for (const r of pages) {
    const hits = handlesInPage(r.plat.startsWith('"twitter') ? `"twitter_username":"${r.h}"` : `https://${r.plat}${r.h}`);
    for (const h of hits) {
      const k = `${h.platform}:${h.handle}`;
      owners.set(k, (owners.get(k) ?? new Set()).add(r.person_id));
      const src = r.url.replace(/^https:\/\/api\.github\.com\/users\//, 'github.com/').replace(/^https?:\/\/(www\.)?/, '');
      const list = linked.get(r.person_id) ?? [];
      if (!list.some((x) => x.platform === h.platform && x.handle === h.handle)) list.push({ ...h, source: src });
      linked.set(r.person_id, list);
    }
  }
  const idx: Index = new Map();
  const put = (k: string | null, c: HandleCandidate) => { if (!k) return; const l = idx.get(k) ?? []; if (!l.includes(c)) l.push(c); idx.set(k, l); };
  for (const p of people) {
    const c: HandleCandidate = { personId: p.id, name: p.name, hidden: false, devpost: p.devpost, github: p.github, instagram: p.instagram, x: p.x,
      linked: (linked.get(p.id) ?? []).filter((l) => (owners.get(`${l.platform}:${l.handle}`)?.size ?? 0) <= 2) };
    for (const k of [normHandle(p.instagram), normHandle(p.x), p.devpost?.toLowerCase() ?? null, p.github?.toLowerCase() ?? null, ...c.linked.map((l) => l.handle)]) put(k, c);
  }
  index = idx;
  log(`handle index: ${people.length} people, ${idx.size} handles, ${[...linked.values()].reduce((n, l) => n + l.length, 0)} handles linked from their pages`);
  return idx;
}

/** Links each mention of the given posts to a person (evidence only) and to an organiser account. */
export async function linkMentions(postIds: string[]): Promise<{ linked: number; orgs: number }> {
  if (!postIds.length) return { linked: 0, orgs: 0 };
  const idx = await handleIndex();
  const rows = await db<{ id: string; post_id: string; handle: string; platform: string; kind: string; author_name: string | null; event_id: string | null }[]>`
    select m.id, m.post_id, m.handle, m.platform, m.kind, p.author_name, coalesce(e.merged_into, e.id) as event_id
    from post_mentions m join event_posts p on p.id = m.post_id left join events e on e.id = p.event_id where m.post_id = any(${postIds}::uuid[])`;
  const accounts = await db<{ handle: string; platform: string; event_id: string }[]>`
    select a.handle, a.platform, coalesce(e.merged_into, e.id) as event_id from event_accounts a join events e on e.id = a.event_id
    where a.handle in (select handle from post_mentions where post_id = any(${postIds}::uuid[]))`;
  let linked = 0, orgs = 0;
  for (const r of rows) {
    const m = matchHandle(r.platform, r.handle, r.kind === 'author' ? r.author_name : null, idx.get(r.handle) ?? []);
    const acc = accounts.filter((a) => a.handle === r.handle && a.platform === r.platform);
    const org = acc.find((a) => a.event_id === r.event_id) ?? acc[0] ?? null;
    const ok = m && m.confidence >= MIN_CONFIDENCE ? m : null;
    await db`update post_mentions set person_id = ${ok?.personId ?? null}, confidence = ${ok?.confidence ?? null}, evidence = ${ok?.evidence ?? null}, org_event_id = ${org?.event_id ?? null} where id = ${r.id}`;
    if (ok) linked++;
    if (org) orgs++;
  }
  // The post's own person_id follows its author link (and is cleared if that person has since been hidden).
  await db`update event_posts p set person_id = (select m.person_id from post_mentions m where m.post_id = p.id and m.kind = 'author' and m.person_id is not null order by m.confidence desc limit 1)
    where p.id = any(${postIds}::uuid[]) and exists (select 1 from post_mentions m where m.post_id = p.id and m.kind = 'author' and m.person_id is not null)`;
  await db`update event_posts p set person_id = null where p.id = any(${postIds}::uuid[]) and person_id in (select id from people where hidden)`;
  return { linked, orgs };
}

/**
 * "attended" edges for people linked to a visible post about an event: author/collaborator "Posted from X", tagged "Tagged in a post from X",
 * @mentioned "Mentioned in a post from X" (only for posts made between 30 days before and 45 days after the event). The source is the post URL.
 * Organiser accounts and hidden people get none. Edges from posts that are now hidden are hidden too. These count as a big room, never "knows".
 */
export async function syncPresence(postIds: string[]): Promise<number> {
  if (!postIds.length) return 0;
  const rows = await db<{ url: string; kind: string; person_id: string; confidence: number; event_id: string; event_name: string; posted_at: Date | null; starts_at: Date | null; ends_at: Date | null }[]>`
    select p.url, m.kind, m.person_id, m.confidence, w.id as event_id, w.name as event_name, p.posted_at, w.starts_at, w.ends_at
    from post_mentions m join event_posts p on p.id = m.post_id join events e on e.id = p.event_id join events w on w.id = coalesce(e.merged_into, e.id)
    join people pe on pe.id = m.person_id
    where m.post_id = any(${postIds}::uuid[]) and not p.hidden and not pe.hidden and m.org_event_id is null and m.confidence >= ${MIN_CONFIDENCE}`;
  let n = 0;
  for (const r of rows) {
    if (r.kind === 'mention') {
      const t = r.posted_at ? +new Date(r.posted_at) : NaN, s = r.starts_at ? +new Date(r.starts_at) : NaN, e = r.ends_at ? +new Date(r.ends_at) : s;
      if (!(t >= s - 30 * 86400_000 && t <= e + 45 * 86400_000)) continue;
    }
    const pr = presenceOf(r.kind as Mention['kind'], r.confidence, r.event_name);
    const before = await db`select 1 from edges where src_id = ${r.person_id} and dst_id = ${r.event_id} and kind = 'attended' and source_url = ${r.url}`;
    await addEdge({ src: { kind: 'person', id: r.person_id }, dst: { kind: 'event', id: r.event_id }, kind: 'attended', evidence: pr.evidence, sourceUrl: r.url, confidence: pr.confidence });
    if (!before.length) n++;
  }
  await db`update edges set hidden = true where not hidden and kind = 'attended' and evidence ~ '^(Posted from|Tagged in a post from|Mentioned in a post from) '
    and source_url in (select url from event_posts where hidden)`;
  return n;
}
export { isPostPresence };

// ---------------------------------------------------------------- events, editions and their official accounts

/** "Hack the Valley 11" -> "hackthevalley": the series name without edition numbers, years or roman numerals. */
export function seriesKey(name: string): string {
  return name.toLowerCase().replace(/\(.*?\)/g, ' ').split(/[\s:|·–—-]+/)
    .filter((w) => w && !/^(?:\d+(?:\.\d+)?|v\d+|'?\d{2}|20\d\d|[ivx]{1,5}|edition|annual|january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|fall|winter|autumn)$/.test(w) && !/^\d+(?:st|nd|rd|th)$/.test(w))
    .join('').replace(/[^a-z0-9]/g, '');
}
/** "Hack the Valley 11" -> "Hack the Valley" for search queries. */
export function seriesName(name: string): string {
  return name.replace(/\(.*?\)/g, ' ').replace(/\s[-–—:|·]\s*(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/gi, ' ').replace(/\b(?:20\d\d|\d+(?:\.\d+)?|v\d+|[IVX]{1,5}|Fall|Spring|Summer|Winter)\b(?!\w)/g, ' ').replace(/[:|·–—-]+\s*$/g, '').replace(/\s+/g, ' ').trim();
}

const PLATFORM_ACCOUNTS = new Set(['devpost', 'devposthacks', 'luma', 'lumahq', 'luma_hq', 'mlh', 'mlhacks', 'majorleaguehacking', 'instagram', 'twitter', 'x', 'tiktok', 'linkedin', 'youtube',
  'google', 'github', 'facebook', 'meta', 'share', 'sharer', 'intent', 'hashtag', 'home', 'explore', 'company', 'school', 'channel', 'user', 'watch', 'embed']);
export const isPlatformAccount = (h: string) => PLATFORM_ACCOUNTS.has(h);

/** Social links on an event's own page and on the first-party website it links to. */
export async function accountsFromPages(eventUrl: string): Promise<{ platform: SocialPlatform; handle: string; url: string; source: string }[]> {
  const out: { platform: SocialPlatform; handle: string; url: string; source: string }[] = [];
  const add = (hs: { platform: SocialPlatform; handle: string }[], source: string) => {
    for (const h of hs) if (!isPlatformAccount(h.handle) && !out.some((o) => o.platform === h.platform && o.handle === h.handle)) out.push({ ...h, url: profileUrl(h.platform, h.handle), source });
  };
  let page;
  try { page = await fetchPage(eventUrl); } catch { return out; }
  add(handlesInPage(page.html), new URL(eventUrl).host.endsWith('devpost.com') ? 'devpost' : new URL(eventUrl).host.includes('luma') ? 'luma' : 'event_page');
  // A Devpost page links the hackathon's own website; read that once too.
  const site = [...page.html.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => m[1]).find((u) => {
    try {
      const h = new URL(u).hostname.replace(/^www\./, '');
      return !/(devpost|luma|lu\.ma|google|instagram|twitter|x\.com|tiktok|linkedin|youtube|facebook|discord|github|medium|notion|typeform|mlh\.io|apple|microsoft|amazon|cloudflare|gstatic|w3\.org|schema\.org|eventbrite|figma|stripe|vercel|zoom|calendar)/.test(h) && !/\.(png|jpe?g|svg|css|js|pdf)$/i.test(u);
    } catch { return false; }
  });
  if (site && new URL(eventUrl).host.endsWith('devpost.com')) {
    try { add(handlesInPage((await fetchPage(site)).html), `website ${new URL(site).hostname.replace(/^www\./, '')}`); } catch { /* site down or blocked */ }
  }
  return out;
}
export const profileUrl = (platform: SocialPlatform, h: string) =>
  platform === 'instagram' ? `https://www.instagram.com/${h}/` : platform === 'x' ? `https://x.com/${h}` : platform === 'tiktok' ? `https://www.tiktok.com/@${h}` : platform === 'linkedin' ? `https://www.linkedin.com/company/${h}/` : `https://www.youtube.com/@${h}`;

// ---------------------------------------------------------------- relevance: which edition of a series a post is about

import { extract, z } from '../packages/core/src/index';
export interface Edition { id: string; name: string; startsAt: string | null; hosts: string[] }
export interface JudgeIn { i: number; platform: string; text: string; url: string; postedAt: string | null }
/**
 * Qwen picks the edition each post is about (index into `editions`), -2 for an earlier edition we do not list, or -1 for not about this
 * series / too vague. The post's own time then has the last word: a post made more than 150 days before or 90 days after an edition
 * starts is not about that edition.
 */
export async function judgeEditions(series: string, editions: Edition[], posts: JudgeIn[], handles: string[]): Promise<{ edition: number; verdict: 'keep' | 'earlier' | 'drop' }[]> {
  const list = editions.map((e, k) => `[${k}] ${e.name} (starts ${e.startsAt?.slice(0, 10) ?? 'unknown'}${e.hosts.length ? `, hosts ${e.hosts.slice(0, 3).join(', ')}` : ''})`).join('\n');
  const out = await qwen.run(() => extract(z.object({ results: z.array(z.object({ i: z.number(), edition: z.number() })) }),
    `You check whether public social posts are about the event series "${series}". Its editions:\n${list}\nIts official accounts: ${handles.join(', ') || 'unknown'}.\n` +
    `For each numbered post return the index of the edition it is about. Return -2 if it is clearly about this series but an earlier edition not listed. Return -1 if it is about something else (another event, a generic hackathon post, an unrelated topic) or too vague to tell. ` +
    `A post counts when its text names the event (or its official account or hashtag) — the posting date tells you which edition. Return {"results":[{"i":number,"edition":number}]} with one entry per post.`,
    posts.map((p) => `${p.i}. [${p.platform}] posted ${p.postedAt?.slice(0, 10) ?? 'date unknown'}: ${p.text.replace(/\s+/g, ' ').slice(0, 400)} (${p.url})`).join('\n')));
  return posts.map((p) => {
    let ed = out.results.find((r) => r.i === p.i)?.edition ?? -1;
    if (ed === -1) return { edition: -1, verdict: 'drop' as const };
    const t = p.postedAt ? Date.parse(p.postedAt) : NaN;
    const fits = (k: number) => { const s = Date.parse(editions[k]?.startsAt ?? ''); return !Number.isFinite(t) || !Number.isFinite(s) || (t >= s - 150 * 86400_000 && t <= s + 90 * 86400_000); };
    if (ed >= 0 && ed < editions.length && fits(ed)) return { edition: ed, verdict: 'keep' as const };
    // The model's edition does not fit the post's date: take the edition whose window holds the date, if any.
    const byTime = editions.map((_, k) => k).filter(fits).sort((a, b) => Math.abs(Date.parse(editions[a].startsAt ?? '') - t) - Math.abs(Date.parse(editions[b].startsAt ?? '') - t))[0];
    if (byTime !== undefined && Number.isFinite(t)) return { edition: byTime, verdict: 'keep' as const };
    ed = -2;
    return { edition: ed, verdict: 'earlier' as const };
  });
}

/** Editions of the series an event belongs to (events whose series key equals, starts or is started by its key). */
export async function editionsOf(eventId: string): Promise<Edition[]> {
  const [ev] = await db<{ name: string }[]>`select coalesce(w.name, e.name) as name from events e left join events w on w.id = e.merged_into where e.id = ${eventId}`;
  if (!ev) return [];
  const key = seriesKey(ev.name);
  const rows = await db<{ id: string; name: string; starts_at: Date | null; hosts: { name: string }[] | null; city: boolean; url: string }[]>`
    select id, name, starts_at, hosts, city, url from events where merged_into is null and kind = 'hackathon' and left(regexp_replace(lower(name), '[^a-z0-9]', '', 'g'), 6) = ${key.slice(0, 6)}`;
  const byUrl = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const k2 = seriesKey(r.name);
    if (!(k2 === key || (key.length >= 6 && k2.startsWith(key)) || (k2.length >= 6 && key.startsWith(k2)))) continue;
    const u = r.url.replace(/\/$/, '').toLowerCase(), prev = byUrl.get(u);
    if (!prev || (r.city && !prev.city) || r.id === eventId) byUrl.set(u, r);
  }
  return [...byUrl.values()].sort((a, b) => +(a.starts_at ?? 0) - +(b.starts_at ?? 0))
    .map((r) => ({ id: r.id, name: r.name, startsAt: r.starts_at?.toISOString() ?? null, hosts: (r.hosts ?? []).map((h) => h.name) }));
}

/** Judges again, on the full caption, posts that discovery judged on a search snippet. */
export async function rejudge(postIds: string[]): Promise<Record<string, number>> {
  const tally: Record<string, number> = {};
  if (!postIds.length) return tally;
  const rows = await db<{ id: string; event_id: string; platform: string; url: string; caption_full: string; posted_at: Date | null; author_handle: string | null }[]>`
    select id, event_id, platform, url, caption_full, posted_at, author_handle from event_posts
    where id = any(${postIds}::uuid[]) and source like 'discover:%' and caption_full is not null`;
  const groups = new Map<string, typeof rows>();
  for (const r of rows) groups.set(r.event_id, [...(groups.get(r.event_id) ?? []), r]);
  await Promise.all([...groups.entries()].map(async ([eventId, posts]) => {
    const eds = await editionsOf(eventId);
    if (!eds.length) return;
    const accts = (await db<{ handle: string }[]>`select distinct handle from event_accounts where event_id = any(${eds.map((e) => e.id)}::uuid[])`).map((a) => `@${a.handle}`);
    for (let k = 0; k < posts.length; k += 8) {
      const b = posts.slice(k, k + 8);
      const v = await judgeEditions(seriesName(eds[eds.length - 1].name), eds, b.map((p, i) => ({ i, platform: p.platform, url: p.url, postedAt: p.posted_at?.toISOString() ?? null, text: `${p.author_handle ? '@' + p.author_handle + ': ' : ''}${p.caption_full}` })), accts).catch(() => null);
      if (!v) continue;
      for (const [i, p] of b.entries()) {
        tally[v[i].verdict] = (tally[v[i].verdict] ?? 0) + 1;
        await db`update event_posts set verdict = ${v[i].verdict}, hidden = ${v[i].verdict !== 'keep'}, event_id = coalesce(${v[i].verdict === 'keep' ? eds[v[i].edition].id : null}::uuid, event_id) where id = ${p.id}`;
      }
    }
  }));
  return tally;
}
