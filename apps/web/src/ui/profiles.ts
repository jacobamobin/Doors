/**
 * Your own profiles (Devpost, GitHub, LinkedIn, Instagram, TikTok) and what the run's rows say about each, and
 * plain-language lines for an agent row. Pure, so it can be tested.
 */

export type ProfileState = 'read' | 'recalled' | 'reading' | 'blocked' | 'failed' | 'unread' | 'unconfirmed' | 'notlinked' | 'none';
export interface ProfileRow { kind: string; label: string; status: string; url?: string | null; title?: string | null; depth?: number }
export interface Profile { site: 'Devpost' | 'GitHub' | 'LinkedIn' | 'Instagram' | 'TikTok' | 'X'; host: string; state: ProfileState; url: string | null }

const SITES: { site: Profile['site']; host: string; re: RegExp }[] = [
  { site: 'Devpost', host: 'devpost.com', re: /devpost\.com/i },
  { site: 'GitHub', host: 'github.com', re: /github\.com/i },
  { site: 'LinkedIn', host: 'linkedin.com', re: /linkedin\.com/i },
  { site: 'Instagram', host: 'instagram.com', re: /instagram\.com/i },
  { site: 'TikTok', host: 'tiktok.com', re: /tiktok\.com/i },
];
/** the six profiles the building panel shows, in its order (X only there: core lists it with the Bright Data profiles) */
const PANEL_SITES: typeof SITES = [
  SITES[2], { site: 'X', host: 'x.com', re: /(^|\.)(x|twitter)\.com/i }, SITES[3], SITES[4], SITES[1], SITES[0],
];

const handleOf = (v: string | null | undefined) => (v ? v.replace(/^https?:\/\/(www\.)?[^/]+\//i, '').replace(/^@/, '').split(/[/?#]/)[0].toLowerCase() : '');

/**
 * A profile row is one whose kind says profile (or which reads the site's root page for a handle) on that site,
 * at depth 0 or 1, for the handle known from the candidate you picked. Without a known handle no row counts
 * (a same-name search hit is someone else's page until core attaches it), so that profile is 'none'.
 * Only a row's own status says read, recalled, reading or failed; no row is 'none'.
 */
export function ownProfiles(rows: ProfileRow[], handles: Partial<Record<Profile['site'], string | null>>): Profile[] {
  return SITES.map(({ site, host, re }) => {
    const want = handleOf(handles[site]);
    const mine = rows.filter((r) => {
      if ((r.depth ?? 0) > 1) return false;
      const onSite = (r.url && re.test(r.url)) || new RegExp(`^${site} profile$`, 'i').test(r.kind);
      if (!onSite) return false;
      const path = r.url ? r.url.replace(/^https?:\/\/(www\.)?[^/]+\/?/i, '').replace(/^@/, '') : '';
      const profileish = /profile/i.test(r.kind) || /^(in\/)?[^/?#]+\/?$/.test(path);
      if (!profileish) return false;
      return !!want && !!r.url && handleOf(r.url.replace(/\/in\//i, '/')) === want;
    });
    // the most telling row wins: read beats recalled beats reading beats failed
    const rank = (s: string) => (s === 'done' ? 0 : s === 'cached' ? 1 : s === 'running' || s === 'extracting' ? 2 : s === 'failed' ? 3 : 4);
    const r = mine.sort((a, b) => rank(a.status) - rank(b.status))[0];
    if (!r) return { site, host, state: 'none' as const, url: null };
    const signIn = /sign[ -]?in|log[ -]?in|authwall|login wall/i.test(`${r.title ?? ''} ${r.label}`);
    const state: ProfileState = r.status === 'done' ? 'read' : r.status === 'cached' ? 'recalled' : r.status === 'running' || r.status === 'extracting' ? 'reading' : r.status === 'failed' ? (signIn ? 'blocked' : 'failed') : 'none';
    return { site, host, state, url: r.url ?? null };
  });
}

export const PROFILE_WORDS: Record<ProfileState, string> = { read: 'Read', recalled: 'In memory', reading: 'Reading', blocked: 'Behind sign-in', failed: 'Could not read', unread: 'Not read yet', unconfirmed: 'Not confirmed', notlinked: 'Not linked', none: 'Not found yet' };

/** core's profile statuses (Swarm.profiles) in this row's words */
const SERVER_STATE: Record<string, ProfileState> = { read: 'read', recalled: 'recalled', reading: 'reading', blocked: 'blocked', unread: 'unread', 'not linked': 'notlinked', 'not attached': 'unconfirmed' };
const RANK: ProfileState[] = ['read', 'recalled', 'reading', 'blocked', 'failed', 'unread', 'unconfirmed', 'notlinked', 'none'];

/**
 * The same five profiles from core's own statuses (the source of truth once /swarm sends `profiles`). The
 * tile's status comes from the best attached row only: a "not attached" row is a same-name profile core found
 * and will not use, so it never lends a tile Read or Reading; a network with only such rows is 'unconfirmed'
 * ("Not confirmed"). One core does not list is 'none'.
 */
export function profilesFromServer(list: { platform: string; url: string | null; status: string }[], sites = SITES): Profile[] {
  return sites.map(({ site, host }) => {
    const mine = list.filter((p) => p.platform.toLowerCase() === site.toLowerCase() || (site === 'X' && p.platform.toLowerCase() === 'twitter')).map((p) => ({ p, st: SERVER_STATE[p.status] ?? 'none' }));
    const best = mine.sort((a, b) => RANK.indexOf(a.st) - RANK.indexOf(b.st))[0];
    return { site, host, state: best?.st ?? 'none', url: best?.p.url ?? null };
  });
}

const SITE_NAMES: Record<string, string> = { linkedin: 'LinkedIn', github: 'GitHub', devpost: 'Devpost', luma: 'Luma', instagram: 'Instagram', x: 'X', twitter: 'X', web: 'the web', google: 'the web' };
/** "faris-abuain" -> "Faris A." */
export function shortName(slug: string): string {
  // drop numbers and id-like tails ("a1b2c3")
  const parts = slug.replace(/[_.]+/g, '-').split('-').filter((p) => /^[a-z]+$/i.test(p)).slice(0, 2);
  if (!parts.length) return slug;
  const cap = (p: string) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
  return parts.length === 1 ? cap(parts[0]) : `${cap(parts[0])} ${parts[1].charAt(0).toUpperCase()}.`;
}

/**
 * A lane's raw line ("Lane 13: search_web linkedin faris-abuain") as a sentence ("Searching LinkedIn for
 * Faris A."); null when the label is not a lane line.
 */
export function laneLine(label: string): string | null {
  const m = /^(?:Reading\s+\w+:\s*)?Lane\s+\d+\s*:\s*([a-z_]+)\s*(.*)$/i.exec(label.trim());
  if (!m) return null;
  const tool = m[1].toLowerCase(), arg = m[2].trim();
  const host = /^https?:\/\//i.test(arg) ? arg.replace(/^https?:\/\/(www\.)?/i, '').split('/')[0] : null;
  if (/search/.test(tool)) {
    const [first, ...rest] = arg.split(/\s+/);
    const site = SITE_NAMES[first?.toLowerCase() ?? ''];
    const who = site ? rest.join(' ') : arg;
    const name = who && /^[a-z0-9-]+$/i.test(who) && who.includes('-') ? shortName(who) : who.replace(/["“”]/g, '');
    return site ? `Searching ${site} for ${name}` : name ? `Searching for ${name}` : 'Searching';
  }
  if (/fetch|scrape|open|read|browse/.test(tool)) return host ? `Reading ${host}` : arg ? `Reading ${arg}` : 'Reading a page';
  if (/verify/.test(tool)) return 'Checking a finding against its source';
  if (/save|record|note/.test(tool)) return 'Saving a finding';
  return null;
}

/** LinkedIn, X, Instagram, TikTok, GitHub, Devpost with core's own status for each (the building panel's tiles) */
/**
 * A site tile's words, the same in the sources ring and the building panel: the count of pages read when there
 * is one; else "Reading" while a page is being read; else the profile's status (none for "not found yet").
 */
export function tileStatus(read: number, live: boolean, own: ProfileState | null): { n: number | null; word: string | null } {
  if (read > 0) return { n: read, word: null };
  if (live) return { n: null, word: 'Reading' };
  return { n: null, word: own && own !== 'none' ? PROFILE_WORDS[own] : null };
}

export const panelProfiles = (list: { platform: string; url: string | null; status: string }[]): Profile[] => profilesFromServer(list, PANEL_SITES);
