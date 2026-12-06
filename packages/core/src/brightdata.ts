// Public profiles (and the recent posts each profile record carries) on LinkedIn, Instagram, X and TikTok through Bright Data's per-site scrapers (Web Scraper API, datasets v3).
// Docs: https://docs.brightdata.com/products/scrapers/linkedin/send-first-request, .../instagram/send-first-request,
// https://docs.brightdata.com/api-reference/scrapers/social-media-apis/tiktok-profiles-collect-by-url,
// https://docs.brightdata.com/api-reference/scrapers/social-media-apis/twitter-profiles-collect-by-url (X profile + posts array: only with
// the max_number_of_posts input, docs.brightdata.com/scrapers/x.com.json),
// Price (brightdata.com/pricing/web-scraper): $1.50 per 1,000 records pay as you go; one profile (with its posts) is one record.
// https://docs.brightdata.com/products/scrapers/scrapers-library/async-requests.
// POST /datasets/v3/scrape?dataset_id=...&format=json answers within a minute (200 + rows), or 202 + snapshot_id: then
// /datasets/v3/progress/{id} until ready and /datasets/v3/snapshot/{id}?format=json. Public data only; nothing logs in as us.
// The identity rule is the caller's: only profiles already tied to a person (person_links, from their own pages) are fetched.
import type { Page } from './fetch';

export type BrightPlatform = 'linkedin' | 'instagram' | 'tiktok' | 'x';
const DATASET: Record<BrightPlatform, string> = {
  linkedin: 'gd_l1viktl72bvl7bjuj0', // LinkedIn people profiles, collect by URL
  instagram: 'gd_l1vikfch901nx3by4', // Instagram profiles, collect by URL
  tiktok: 'gd_l1villgoiiidt09ci', // TikTok profiles, collect by URL
  x: 'gd_lwxmeb2u1cniijd7t4', // X (Twitter) profiles, collect by URL (includes recent posts)
};
const BASE = 'https://api.brightdata.com/datasets/v3';

/** Requests this process may make in all (BRIGHTDATA_MAX_REQUESTS, default 1500) and per live run (BRIGHTDATA_SESSION_REQUESTS, default 20). */
export const BRIGHT_MAX = Number(process.env.BRIGHTDATA_MAX_REQUESTS ?? 1500);
export const BRIGHT_PER_SESSION = Number(process.env.BRIGHTDATA_SESSION_REQUESTS ?? 20);
/** Requests started per minute in this process, at most (BRIGHTDATA_PER_MINUTE, default 30): starts are spaced evenly. */
export const BRIGHT_PER_MINUTE = Math.max(1, Number(process.env.BRIGHTDATA_PER_MINUTE ?? 30));
let nextStart = 0;
/** Waits for this process's next request start (60 s / BRIGHT_PER_MINUTE apart). */
async function paced(): Promise<void> {
  const gap = 60_000 / BRIGHT_PER_MINUTE, now = Date.now(), at = Math.max(now, nextStart);
  nextStart = at + gap;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}
export const brightStats = { requests: 0, ok: 0, blocked: 0, failed: 0, timeouts: 0 };
export const brightConfigured = () => !!process.env.BRIGHTDATA_API_KEY;
export const brightCapReached = () => brightStats.requests >= BRIGHT_MAX;

/** Which Bright Data scraper serves a URL (profile pages only), or null. Pure. */
export function brightPlatformOf(url: string): BrightPlatform | null {
  let u: URL; try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  if (host === 'linkedin.com' && parts[0] === 'in' && parts[1]) return 'linkedin';
  if (host === 'instagram.com' && parts.length === 1 && !['p', 'reel', 'explore', 'accounts'].includes(parts[0])) return 'instagram';
  if (host === 'tiktok.com' && parts.length === 1 && parts[0].startsWith('@')) return 'tiktok';
  if ((host === 'x.com' || host === 'twitter.com') && parts.length === 1 && /^[A-Za-z0-9_]{1,15}$/.test(parts[0])
    && !['home', 'search', 'explore', 'i', 'intent', 'share', 'hashtag', 'login', 'signup', 'settings', 'messages', 'notifications'].includes(parts[0].toLowerCase())) return 'x';
  return null;
}

/** Per-session budget: a counter the caller keeps for one run. */
export class BrightBudget { used = 0; constructor(public cap = BRIGHT_PER_SESSION) {} can() { return brightConfigured() && this.used < this.cap && !brightCapReached(); } take() { this.used++; } }

export type BrightResult = { status: 'ok'; row: Record<string, unknown>; page: Page } | { status: 'blocked'; reason: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One dataset request (`query` after dataset_id), with the scrape-or-snapshot dance. Rows, or a blocked reason. Counts and paces it. */
export async function brightRows(query: string, input: Record<string, unknown>[], o: { timeoutMs?: number; fetchImpl?: typeof fetch }): Promise<{ rows: Record<string, unknown>[] } | { reason: string }> {
  const key = process.env.BRIGHTDATA_API_KEY;
  if (!key) return { reason: 'Bright Data not configured' };
  if (brightCapReached()) return { reason: `Bright Data request cap (${BRIGHT_MAX}) reached` };
  const f = o.fetchImpl ?? fetch;
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  brightStats.requests++;
  await paced();
  const deadline = Date.now() + (o.timeoutMs ?? 75_000);
  const left = () => Math.max(1000, deadline - Date.now());
  try {
    const res = await f(`${BASE}/scrape?dataset_id=${query}&format=json&include_errors=true`, { method: 'POST', headers, body: JSON.stringify(input), signal: AbortSignal.timeout(left()) });
    let rows: unknown;
    if (res.status === 202) {
      const { snapshot_id: id } = (await res.json()) as { snapshot_id?: string };
      if (!id) throw new Error('202 without snapshot_id');
      for (;;) {
        if (Date.now() > deadline) { brightStats.timeouts++; return { reason: 'Bright Data timed out' }; }
        await sleep(3000);
        const p = await f(`${BASE}/progress/${id}`, { headers, signal: AbortSignal.timeout(left()) });
        const st = ((await p.json().catch(() => ({}))) as { status?: string }).status;
        if (st === 'ready') break;
        if (st === 'failed' || st === 'canceled') throw new Error(`snapshot ${st}`);
      }
      const d = await f(`${BASE}/snapshot/${id}?format=json`, { headers, signal: AbortSignal.timeout(left()) });
      if (!d.ok) throw new Error(`snapshot HTTP ${d.status}`);
      rows = await d.json();
    } else {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      rows = await res.json();
    }
    return { rows: arr(Array.isArray(rows) ? rows : [rows]) };
  } catch (e) {
    const n = (e as Error)?.name;
    if (n === 'TimeoutError' || n === 'AbortError') { brightStats.timeouts++; return { reason: 'Bright Data timed out' }; }
    brightStats.failed++;
    return { reason: String((e as Error)?.message ?? e).slice(0, 120) };
  }
}

/** One profile through Bright Data, within `timeoutMs` (default 75 s). Never throws: a failure is { status: 'blocked', reason }. */
export async function brightProfile(url: string, o: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}): Promise<BrightResult> {
  const platform = brightPlatformOf(url);
  if (!platform) return { status: 'blocked', reason: 'not a profile url Bright Data serves' };
  const r = await brightRows(DATASET[platform], [{ url, ...(platform === 'x' ? { max_number_of_posts: 10 } : {}) }], o);
  if ('reason' in r) return { status: 'blocked', reason: r.reason };
  const row = r.rows[0];
  const why = !row ? 'no data returned' : row.error || row.error_code ? String(row.error ?? row.error_code).slice(0, 120) : row.is_private === true || row.private_account === true ? 'private account' : null;
  if (why) { brightStats.blocked++; return { status: 'blocked', reason: why }; }
  brightStats.ok++;
  return { status: 'ok', row: row!, page: { url, html: '', markdown: brightMarkdown(platform, row!), title: brightTitle(platform, row!) } };
}

/** Posts scrapers, discover by profile: X and Instagram only (a fixed small count; billed per post record). */
const POSTS: Partial<Record<BrightPlatform, { query: string; input: Record<string, unknown> }>> = {
  x: { query: 'gd_lwxkxvnf1cynvib9co&type=discover_new&discover_by=profile_url', input: { num_of_posts: 5 } },
  instagram: { query: 'gd_lk5ns7kz21pck8jpis&type=discover_new&discover_by=url', input: { num_of_posts: 6 } },
};
/** Recent posts from a profile when its profile record carried none (one more request; at most 5-6 post records). Pure mapping via brightPosts. */
export async function brightRecentPosts(url: string, o: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}): Promise<BrightPost[] | null> {
  const platform = brightPlatformOf(url);
  const spec = platform ? POSTS[platform] : undefined;
  if (!platform || !spec) return null;
  const r = await brightRows(spec.query, [{ url, ...spec.input }], o);
  if ('reason' in r) return null;
  const rows = r.rows.filter((x) => !x.error && !x.error_code);
  // The posts scrapers return one row per post, shaped like a profile record's post items (url / description / date_posted / photos).
  return brightPosts(platform, { posts: rows.map((x) => ({ ...x, post_url: x.url, image: Array.isArray(x.photos) ? x.photos[0] : undefined,
    caption: x.description ?? x.caption, image_url: x.thumbnail ?? x.display_url ?? (Array.isArray(x.photos) ? x.photos[0] : undefined), datetime: x.date_posted })) });
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const arr = (v: unknown) => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Record<string, unknown>[]) : []);

export function brightTitle(platform: BrightPlatform, r: Record<string, unknown>): string {
  const name = str(r.name) || str(r.full_name) || str(r.nickname) || str(r.profile_name) || str(r.account);
  return `${name || 'Profile'} | ${platform === 'linkedin' ? 'LinkedIn' : platform === 'instagram' ? 'Instagram' : platform === 'x' ? 'X' : 'TikTok'}`;
}

/** The profile as plain text for the stored copy (what the agents read and quote from). Only fields the scraper returned. Pure. */
export function brightMarkdown(platform: BrightPlatform, r: Record<string, unknown>): string {
  const out: string[] = [];
  const line = (label: string, v: unknown) => { const s = str(v); if (s) out.push(`${label}: ${s}`); };
  if (platform === 'linkedin') {
    out.push(`# ${str(r.name)}`);
    const cc = (r.current_company ?? {}) as Record<string, unknown>;
    line('Headline', r.position); line('Current company', cc.name ?? r.current_company_name); line('Title at current company', cc.title);
    line('Location', r.city); line('Followers', r.followers); line('Connections', r.connections);
    if (str(r.about)) out.push('', '## About', str(r.about));
    const exp = arr(r.experience);
    if (exp.length) { out.push('', '## Experience'); for (const e of exp.slice(0, 15)) out.push(`- ${[str(e.title), str(e.company), [str(e.start_date), str(e.end_date)].filter(Boolean).join(' - ')].filter(Boolean).join(', ')}`); }
    const edu = arr(r.education);
    if (edu.length) { out.push('', '## Education'); for (const e of edu.slice(0, 8)) out.push(`- ${[str(e.title), str(e.degree), str(e.field), [str(e.start_year), str(e.end_year)].filter(Boolean).join(' - ')].filter(Boolean).join(', ')}`); }
    for (const [k, h] of [['projects', 'Projects'], ['honors_and_awards', 'Honors and awards'], ['organizations', 'Organizations'], ['certifications', 'Certifications']] as const) {
      const xs = arr(r[k]); if (xs.length) { out.push('', `## ${h}`); for (const x of xs.slice(0, 10)) out.push(`- ${[str(x.title), str(x.subtitle ?? x.publication ?? x.issuer), str(x.description)].filter(Boolean).join(', ')}`); }
    }
    const posts = arr(r.posts); // their own posts (`activity` is what they reacted to)
    if (posts.length) { out.push('', '## Recent posts'); for (const p of posts.slice(0, 10)) out.push(`- ${str(p.title) || str(p.interaction)}${str(p.link) ? ` (${str(p.link)})` : ''}${str(p.img) ? ` [image: ${str(p.img)}]` : ''}`); }
  } else if (platform === 'instagram') {
    out.push(`# ${str(r.full_name) || str(r.account)} (@${str(r.account) || str(r.profile_name)})`);
    line('Bio', r.biography); line('Link', r.external_url); line('Followers', r.followers); line('Following', r.following); line('Posts', r.posts_count);
    const posts = arr(r.posts);
    if (posts.length) { out.push('', '## Recent posts'); for (const p of posts.slice(0, 12)) out.push(`- ${str(p.caption).slice(0, 300) || '(no caption)'}${str(p.url) ? ` (${str(p.url)})` : ''}${str(p.image_url) ? ` [image: ${str(p.image_url)}]` : ''}`); }
  } else if (platform === 'x') {
    out.push(`# ${str(r.profile_name)} (@${str(r.id) || str(r.x_id)})`);
    line('Bio', r.biography); line('Link', r.external_link); line('Location', r.location); line('Followers', r.followers); line('Following', r.following); line('Posts', r.posts_count); line('Joined', r.date_joined);
  } else {
    out.push(`# ${str(r.nickname)} (@${str(r.account_id)})`);
    line('Bio', r.biography); line('Link', r.bio_link); line('Followers', r.followers); line('Following', r.following); line('Likes', r.likes); line('Videos', r.videos_count); line('Region', r.region);
  }
  if (platform === 'x' || platform === 'tiktok') {
    const posts = brightPosts(platform, r);
    if (posts.length) { out.push('', '## Recent posts'); for (const p of posts.slice(0, 12)) out.push(`- ${(p.text ?? '').slice(0, 300) || '(no text)'} (${p.url})`); }
  }
  return out.join('\n');
}

/** One post from a profile record, in the shape we store (event_posts). Only what the scraper returned. */
export interface BrightPost { url: string; text: string | null; postedAt: string | null; mediaUrl: string | null; likes: number | null; comments: number | null; views: number | null; kind: 'post' | 'reel' | 'video' }
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null);
const date = (v: unknown) => { const s = str(v); if (!s) return null; const d = /^\d{9,13}$/.test(s) ? new Date(Number(s) * (s.length <= 10 ? 1000 : 1)) : new Date(s); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
const https = (v: unknown) => { const s = str(v); return /^https:\/\//.test(s) ? s : null; };

/** The recent posts a profile record carries (the person's own posts only: LinkedIn `activity` is what they liked, so it is left out). Pure. */
export function brightPosts(platform: BrightPlatform, r: Record<string, unknown>): BrightPost[] {
  const out: BrightPost[] = [];
  const push = (p: BrightPost | null) => { if (p && p.url && !out.some((x) => x.url === p.url)) out.push(p); };
  if (platform === 'instagram') for (const p of arr(r.posts)) {
    const url = https(p.url); if (!url) continue;
    push({ url, text: str(p.caption) || null, postedAt: date(p.datetime ?? p.date_posted), mediaUrl: https(p.image_url ?? p.thumbnail ?? p.display_url),
      likes: num(p.likes), comments: num(p.comments), views: num(p.video_view_count ?? p.views), kind: /reel|video|clip/i.test(str(p.content_type)) || /\/reel\//.test(url) ? 'reel' : 'post' });
  }
  else if (platform === 'x') for (const p of arr(r.posts)) {
    const url = https(p.post_url ?? p.url); if (!url) continue;
    push({ url, text: str(p.description ?? p.text) || null, postedAt: date(p.date_posted), mediaUrl: https(p.image ?? (Array.isArray(p.photos) ? p.photos[0] : null)), likes: num(p.likes), comments: num(p.replies), views: num(p.views), kind: 'post' });
  }
  else if (platform === 'linkedin') for (const p of arr(r.posts)) {
    const url = https(p.link ?? p.url); if (!url) continue;
    push({ url, text: str(p.title ?? p.text) || null, postedAt: date(p.created_at ?? p.date), mediaUrl: https(p.img ?? p.image), likes: num(p.likes), comments: num(p.comments), views: null, kind: 'post' });
  }
  else for (const p of [...arr(r.top_videos), ...arr(r.top_posts_data), ...arr(r.posts)]) {
    const url = https(p.video_url ?? p.url ?? p.post_url); if (!url || !/tiktok\.com/.test(url)) continue;
    push({ url, text: str(p.description ?? p.title) || null, postedAt: date(p.create_date ?? p.create_time ?? p.date_posted), mediaUrl: https(p.cover_image ?? p.cover ?? p.thumbnail),
      likes: num(p.diggcount ?? p.likes), comments: num(p.commentcount ?? p.comments), views: num(p.playcount ?? p.views), kind: 'video' });
  }
  return out.slice(0, 24);
}

/** Profile fields worth showing (headline/bio, follower counts) from a record. Pure. */
export function brightSummary(platform: BrightPlatform, r: Record<string, unknown>): Record<string, string | number | null> {
  const cc = (r.current_company ?? {}) as Record<string, unknown>;
  return {
    name: str(r.name) || str(r.full_name) || str(r.profile_name) || str(r.nickname) || null,
    headline: platform === 'linkedin' ? str(r.position) || null : null,
    bio: (platform === 'linkedin' ? str(r.about) : str(r.biography)).slice(0, 600) || null,
    company: platform === 'linkedin' ? str(cc.name ?? r.current_company_name) || null : null,
    followers: num(r.followers), following: num(r.following), posts: num(r.posts_count ?? r.videos_count),
  };
}
