// Public profiles on LinkedIn, Instagram and TikTok through Bright Data's per-site scrapers (Web Scraper API, datasets v3).
// Docs: https://docs.brightdata.com/products/scrapers/linkedin/send-first-request, .../instagram/send-first-request,
// https://docs.brightdata.com/api-reference/scrapers/social-media-apis/tiktok-profiles-collect-by-url,
// https://docs.brightdata.com/products/scrapers/scrapers-library/async-requests.
// POST /datasets/v3/scrape?dataset_id=...&format=json answers within a minute (200 + rows), or 202 + snapshot_id: then
// /datasets/v3/progress/{id} until ready and /datasets/v3/snapshot/{id}?format=json. Public data only; nothing logs in as us.
// The identity rule is the caller's: only profiles already tied to a person (person_links, from their own pages) are fetched.
import type { Page } from './fetch';

export type BrightPlatform = 'linkedin' | 'instagram' | 'tiktok';
const DATASET: Record<BrightPlatform, string> = {
  linkedin: 'gd_l1viktl72bvl7bjuj0', // LinkedIn people profiles, collect by URL
  instagram: 'gd_l1vikfch901nx3by4', // Instagram profiles, collect by URL
  tiktok: 'gd_l1villgoiiidt09ci', // TikTok profiles, collect by URL
};
const BASE = 'https://api.brightdata.com/datasets/v3';

/** Requests this process may make in all (BRIGHTDATA_MAX_REQUESTS, default 300) and per session (BRIGHTDATA_SESSION_REQUESTS, default 8). */
export const BRIGHT_MAX = Number(process.env.BRIGHTDATA_MAX_REQUESTS ?? 300);
export const BRIGHT_PER_SESSION = Number(process.env.BRIGHTDATA_SESSION_REQUESTS ?? 8);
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
  return null;
}

/** Per-session budget: a counter the caller keeps for one run. */
export class BrightBudget { used = 0; constructor(public cap = BRIGHT_PER_SESSION) {} can() { return brightConfigured() && this.used < this.cap && !brightCapReached(); } take() { this.used++; } }

export type BrightResult = { status: 'ok'; row: Record<string, unknown>; page: Page } | { status: 'blocked'; reason: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One profile through Bright Data, within `timeoutMs` (default 75 s). Never throws: a failure is { status: 'blocked', reason }. */
export async function brightProfile(url: string, o: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}): Promise<BrightResult> {
  const platform = brightPlatformOf(url);
  if (!platform) return { status: 'blocked', reason: 'not a profile url Bright Data serves' };
  const key = process.env.BRIGHTDATA_API_KEY;
  if (!key) return { status: 'blocked', reason: 'Bright Data not configured' };
  if (brightCapReached()) return { status: 'blocked', reason: `Bright Data request cap (${BRIGHT_MAX}) reached` };
  const f = o.fetchImpl ?? fetch;
  const deadline = Date.now() + (o.timeoutMs ?? 75_000);
  const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  const left = () => Math.max(1000, deadline - Date.now());
  brightStats.requests++;
  try {
    const res = await f(`${BASE}/scrape?dataset_id=${DATASET[platform]}&format=json&include_errors=true`, {
      method: 'POST', headers, body: JSON.stringify([{ url }]), signal: AbortSignal.timeout(left()) });
    let rows: unknown;
    if (res.status === 202) {
      const { snapshot_id: id } = (await res.json()) as { snapshot_id?: string };
      if (!id) throw new Error('202 without snapshot_id');
      for (;;) {
        if (Date.now() > deadline) { brightStats.timeouts++; return { status: 'blocked', reason: 'Bright Data timed out' }; }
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
    const row = (Array.isArray(rows) ? rows[0] : rows) as Record<string, unknown> | undefined;
    const why = !row ? 'no data returned' : row.error || row.error_code ? String(row.error ?? row.error_code).slice(0, 120) : row.is_private === true ? 'private account' : null;
    if (why) { brightStats.blocked++; return { status: 'blocked', reason: why }; }
    brightStats.ok++;
    return { status: 'ok', row: row!, page: { url, html: '', markdown: brightMarkdown(platform, row!), title: brightTitle(platform, row!) } };
  } catch (e) {
    const n = (e as Error)?.name;
    if (n === 'TimeoutError' || n === 'AbortError') { brightStats.timeouts++; return { status: 'blocked', reason: 'Bright Data timed out' }; }
    brightStats.failed++;
    return { status: 'blocked', reason: String((e as Error)?.message ?? e).slice(0, 120) };
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const arr = (v: unknown) => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Record<string, unknown>[]) : []);

export function brightTitle(platform: BrightPlatform, r: Record<string, unknown>): string {
  const name = str(r.name) || str(r.full_name) || str(r.nickname) || str(r.profile_name) || str(r.account);
  return `${name || 'Profile'} | ${platform === 'linkedin' ? 'LinkedIn' : platform === 'instagram' ? 'Instagram' : 'TikTok'}`;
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
    const posts = [...arr(r.posts), ...arr(r.activity)];
    if (posts.length) { out.push('', '## Recent posts'); for (const p of posts.slice(0, 10)) out.push(`- ${str(p.title) || str(p.interaction)}${str(p.link) ? ` (${str(p.link)})` : ''}${str(p.img) ? ` [image: ${str(p.img)}]` : ''}`); }
  } else if (platform === 'instagram') {
    out.push(`# ${str(r.full_name) || str(r.account)} (@${str(r.account) || str(r.profile_name)})`);
    line('Bio', r.biography); line('Link', r.external_url); line('Followers', r.followers); line('Following', r.following); line('Posts', r.posts_count);
    const posts = arr(r.posts);
    if (posts.length) { out.push('', '## Recent posts'); for (const p of posts.slice(0, 12)) out.push(`- ${str(p.caption).slice(0, 300) || '(no caption)'}${str(p.url) ? ` (${str(p.url)})` : ''}${str(p.image_url) ? ` [image: ${str(p.image_url)}]` : ''}`); }
  } else {
    out.push(`# ${str(r.nickname)} (@${str(r.account_id)})`);
    line('Bio', r.biography); line('Link', r.bio_link); line('Followers', r.followers); line('Following', r.following); line('Likes', r.likes); line('Videos', r.videos_count); line('Region', r.region);
  }
  return out.join('\n');
}
