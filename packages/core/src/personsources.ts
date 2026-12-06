// Personal sources for one person: their public LinkedIn, personal site, GitHub, X, YouTube and Instagram profile pages.
// Identity rules (never on a name alone):
//  - a profile is attached only when a page already tied to the person links to it (their Devpost or GitHub profile, or a site
//    confirmed below), or it is already in person_links (written from those same profiles);
//  - a search hit counts only when the page itself links back to their Devpost or GitHub handle (a reciprocal link);
//  - no login, no cookies: social profiles are read once through a rendered public fetch; a page behind a sign-in wall stores nothing.
import { sql } from './sql';
import { classifyLink, parseDevpostProfilePage, parseGithubProfile, type ProfileLink } from './profiles';
import { linksIn } from './agentroles';
import { createFetcher, type Page } from './fetch';
import { cachedSearch, paidSearch, SpendGuard } from './toolagent';

/** Per-session Firecrawl budget for personal sources (a search is 2 credits, a scrape 1): 3 x 2 + 9 = 15 credits. */
export const SOURCE_CAPS = { searches: Number(process.env.SOURCES_SEARCHES ?? 3), scrapes: Number(process.env.SOURCES_SCRAPES ?? 9), exaUsd: 0 };
export const SOURCE_CREDITS = SOURCE_CAPS.searches * 2 + SOURCE_CAPS.scrapes;

/** A fetcher that stores nothing itself: a page is written only after the sign-in check below. */
const noStore = createFetcher({ cache: { get: async () => null, put: async () => {} } });
/** Platforms whose public profile needs a rendered read (one Firecrawl scrape). */
const RENDER = new Set(['linkedin', 'instagram', 'x']);
const KEEP = new Set(['linkedin', 'instagram', 'x', 'youtube', 'github', 'site']);

export interface SourceProfile { platform: string; handle: string | null; url: string; via: string; stored: boolean; note?: string }
export type SourceStep = (s: { tool: string; arg: string; ms: number; bytes: number; ok: boolean; note?: string }) => void;

const WALL = /authwall|sign in to (?:view|see|continue)|log ?in to (?:see|view|continue)|sign up to see|join (?:linkedin|now) to (?:see|view)|create an account to|you need to log ?in|this (?:page|account) (?:isn.t|is not) available|something went wrong\. try reloading/i;
const SUBSTANCE: Record<string, RegExp> = {
  linkedin: /experience|education|about|activity|followers|connections/i,
  instagram: /followers|following|posts/i,
  x: /followers|following|joined/i,
  youtube: /subscribers|videos/i,
};
/** True when a fetched profile is a sign-in wall (or too thin to be the public profile). Pure. */
export function behindSignIn(md: string, platform: string): boolean {
  const text = md.replace(/\s+/g, ' ').trim();
  if (text.length < 300) return true;
  const sub = SUBSTANCE[platform];
  if (sub && !sub.test(text)) return true;
  return WALL.test(text.slice(0, 3000)) && text.length < 2500;
}

/** True when a page links back to one of the person's own profile handles (devpost.com/x or github.com/x). Pure. */
export function linksBack(text: string, handles: string[]): boolean {
  const t = text.toLowerCase();
  return handles.some((h) => new RegExp(`${h.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![a-z0-9_-])`).test(t));
}

const keyOf = (u: string) => u.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '').toLowerCase();

async function store(p: Page, title: string) {
  let host = ''; try { host = new URL(p.url).host; } catch { /* keep empty */ }
  const md = p.markdown.replace(/\0/g, '').replace(/\S{1500,}/g, (w) => w.slice(0, 200)).slice(0, 20_000);
  await sql()`insert into sources (url, host, title, html, markdown, fetched_at) values (${p.url}, ${host}, ${title.replace(/\0/g, '').slice(0, 300)}, '', ${md}, now())
    on conflict (url) do update set markdown = excluded.markdown, title = excluded.title, fetched_at = now()`;
}

/**
 * Finds and reads the person's own profiles. Searches and scrapes go through `spend` (pass a SpendGuard with SOURCE_CAPS, child of the run's).
 * Returns every profile link found and which ones are now stored (readable by read_stored), with a note for the ones that are not.
 */
export async function discoverSources(personId: string, spend: SpendGuard, step: SourceStep = () => {}, o: { maxReads?: number } = {}): Promise<{ name: string; profiles: SourceProfile[] } | null> {
  const db = sql();
  const [p] = await db`select name, devpost, github, site, linkedin from people where id = ${personId} and not hidden`;
  if (!p) return null;
  const handles = [p.devpost && `devpost.com/${String(p.devpost).toLowerCase()}`, p.github && `github.com/${String(p.github).toLowerCase()}`].filter(Boolean) as string[];
  const found = new Map<string, SourceProfile & { backlink?: boolean }>();
  const add = (l: ProfileLink | null, via: string, backlink = false) => {
    if (!l || !KEEP.has(l.platform)) return;
    // Their own GitHub is a root, not a find; another GitHub account is only kept when it is linked from their own pages.
    if (l.platform === 'github' && p.github && l.handle === String(p.github).toLowerCase()) return;
    const k = keyOf(l.url);
    if (!found.has(k)) found.set(k, { platform: l.platform, handle: l.handle, url: l.url, via, stored: false, ...(backlink ? { backlink } : {}) });
  };
  const timed = async <T>(tool: string, arg: string, f: () => Promise<T>, size: (v: T) => number, note?: (v: T) => string | undefined): Promise<T | null> => {
    const t0 = Date.now();
    try { const v = await f(); step({ tool, arg, ms: Date.now() - t0, bytes: size(v), ok: true, note: note?.(v) }); return v; }
    catch (e) { step({ tool, arg, ms: Date.now() - t0, bytes: 0, ok: false, note: String((e as Error)?.message ?? e).slice(0, 80) }); return null; }
  };

  // 1. Links already recorded from their own profiles.
  const known = await db`select platform, handle, url, source from person_links where person_id = ${personId}`;
  for (const r of known) add({ platform: r.platform, handle: r.handle, url: r.url } as ProfileLink, r.source as string);
  // 2. The links block of their own Devpost and GitHub profiles (free direct reads; parsed, not every link on the page).
  // Stored copies first (nearly every Devpost profile is stored with its HTML); a free direct read only when none is.
  const htmlOf = async (u: string): Promise<string | null> => {
    const [r] = await db`select html from sources where url = ${u} and length(coalesce(html, '')) > 1000`;
    if (r) { step({ tool: 'read_stored', arg: u, ms: 0, bytes: (r.html as string).length, ok: true }); return r.html as string; }
    const pg = await timed('fetch_page', u, () => noStore.fetchPage(u, { direct: true }), (x) => x.markdown.length);
    return pg?.html || null;
  };
  if (!known.length) {
    if (p.devpost) { const u = `https://devpost.com/${p.devpost}`; const h = await htmlOf(u); for (const l of (h ? parseDevpostProfilePage(h)?.links : null) ?? []) add(l, u); }
    if (p.github && !found.size) { const u = `https://github.com/${p.github}`; const h = await htmlOf(u); for (const l of (h ? parseGithubProfile(h)?.links : null) ?? []) add(l, u); }
  }
  if (p.site) add(classifyLink(p.site as string), 'people.site');
  const has = (pl: string) => [...found.values()].some((x) => x.platform === pl);

  // 3. A few searches when their own pages name no site or LinkedIn. A hit is kept only when it links back to their handle.
  if (handles.length && (!has('site') || !has('linkedin'))) {
    const handle = p.github ?? p.devpost;
    const queries = [`"${p.name}" ${handle}`, ...(!has('linkedin') ? [`"${p.name}" ${handle} linkedin`] : [])];
    for (const q of queries) {
      let hits = await cachedSearch(q);
      if (!hits) {
        if (!spend.canSearch()) break;
        spend.search();
        hits = await timed('search_web', q, () => paidSearch(q), (x) => JSON.stringify(x ?? []).length, (x) => `${(x ?? []).length} results`);
      } else step({ tool: 'search_web', arg: q, ms: 0, bytes: JSON.stringify(hits).length, ok: true, note: 'stored results' });
      for (const h of (hits ?? []).slice(0, 5)) {
        const l = classifyLink(h.url);
        if (!l || !KEEP.has(l.platform) || found.has(keyOf(l.url))) continue;
        if (l.platform === 'site') {
          // A personal site: free direct read; kept only when it links back to their Devpost or GitHub.
          const pg = await timed('fetch_page', h.url, () => noStore.fetchPage(h.url, { direct: true }), (x) => x.markdown.length);
          if (!pg || !linksBack(pg.html + pg.markdown, handles)) continue;
          add({ platform: 'site', handle: null, url: pg.url }, pg.url);
          const s = found.get(keyOf(pg.url));
          if (s && !behindSignIn(pg.markdown, 'site')) { await store(pg, pg.title || h.title); s.stored = true; s.note = `links back to ${handles.join(' / ')}`; }
          for (const x of linksIn(pg.markdown)) { const c = classifyLink(x); if (c && c.platform !== 'site') add(c, pg.url); }
        } else if (l.platform !== 'github') add(l, h.url, true); // a social hit: needs a link back once read
      }
    }
  }

  // Their own site (linked from their own profile, or confirmed by a link back) names their social profiles: those are theirs too.
  const ownSiteLinks = (md: string, via: string) => { for (const x of linksIn(md)) { const c = classifyLink(x); if (c && c.platform !== 'site' && c.platform !== 'github') add(c, via); } };
  // 4. Read each profile once (free reads first; one rendered read for LinkedIn, Instagram and X while the budget lasts).
  let reads = 0;
  for (const s of found.values()) {
    if (s.stored || reads >= (o.maxReads ?? 8)) continue;
    const [had] = await db`select markdown from sources where url = ${s.url} and fetched_at > now() - interval '14 days' and length(coalesce(markdown, '')) > 300`;
    if (had) {
      s.stored = true; s.note = 'stored copy';
      step({ tool: 'read_stored', arg: s.url, ms: 0, bytes: (had.markdown as string).length, ok: true, note: 'stored copy' });
      if (s.platform === 'site') ownSiteLinks(had.markdown as string, s.url);
      continue;
    }
    const render = RENDER.has(s.platform);
    if (render && !spend.canScrape()) { s.note = 'scrape budget for this session used'; continue; }
    if (render) spend.scrape();
    reads++;
    const pg = await timed('fetch_page', s.url, () => noStore.fetchPage(s.url, render ? { render: true } : { direct: true }), (x) => x.markdown.length);
    if (!pg) { s.note = 'could not read'; continue; }
    if (behindSignIn(pg.markdown, s.platform)) { s.note = 'behind a sign-in wall: nothing stored'; continue; }
    if (s.backlink && !linksBack(pg.html + pg.markdown, handles)) { s.note = 'no link back to their profile: not attached'; continue; }
    await store({ ...pg, url: s.url }, pg.title || `${p.name} on ${s.platform}`);
    s.stored = true;
    if (s.platform === 'site') ownSiteLinks(pg.markdown, s.url);
  }

  // 5. Record what is now tied to them (the page that links it is the source).
  for (const s of found.values()) {
    if (!s.stored && s.via === 'people.site') continue;
    if (s.backlink && !s.stored) continue;
    await db`insert into person_links (person_id, platform, handle, url, source) values (${personId}, ${s.platform}, ${s.handle}, ${s.url}, ${s.via}) on conflict do nothing`.catch(() => null);
    if (s.platform === 'linkedin' && s.handle && !p.linkedin) await db`update people set linkedin = ${s.handle} where id = ${personId} and linkedin is null`.catch(() => null);
  }
  return { name: p.name as string, profiles: [...found.values()].map(({ backlink: _b, ...x }) => x) };
}
