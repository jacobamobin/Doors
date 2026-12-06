/**
 * One source of truth for the run's numbers and for the sites it read. Every screen that shows a count (the
 * launch sequence, the sources ring, the building panel, the briefing chips, the agents view, its dock and the
 * Agents row) reads them from here, so they always agree. Pure: no React, no store.
 *
 * What each number means:
 *   agents   the most agents this run has had working side by side (the run's lanes); null when it reports none
 *   working  agents working right now (the server's slots in use, else the lanes the stream shows at work)
 *   pages    distinct pages read for you, read now or fetched from an earlier run; never fewer than the server reported
 *   sites    distinct sites those pages are on
 *   people   people found: the largest of the server's counts (swarm totals, the status stream) and the people in your map
 *            besides you, so a screen never shows fewer than the server has reported
 *   events   events found (same rule)
 *   calls    model calls this run, as core counts them (never computed here)
 */
import type { Profile, ProfileState } from '../profiles';
import type { Swarm, SwarmAgent } from './data';

// the same rule as data.ts siteLabel (core's site key by name, else the row's source), kept here so this file stays pure
const SITE_NAMES: Record<string, string> = { devpost: 'Devpost', github: 'GitHub', linkedin: 'LinkedIn', instagram: 'Instagram', tiktok: 'TikTok', x: 'X', youtube: 'YouTube', luma: 'Luma', personal: 'Your site' };
const siteLabel = (a: Pick<SwarmAgent, 'site' | 'source'>): string => (a.site && SITE_NAMES[a.site]) || a.source;

export interface RunCounts { agents: number | null; working: number | null; pages: number; sites: number; people: number | null; events: number | null; calls: number | null }
/** n and unit are what a site's chip shows ("Instagram · 38 profiles", "Devpost · 147 pages"): core's count of profiles read on that
 * network when it sends one, else the pages read on that site in this run. A site with nothing read and nothing being read is left out. */
export interface ReadSite { site: string; host: string; pages: SwarmAgent[]; read: number; live: number; own: ProfileState | null; n: number; unit: 'profiles' | 'pages' }
/** the networks whose profiles core counts (Swarm.totals.profilesRead keys) */
export const NETWORKS: Record<string, string> = { linkedin: 'LinkedIn', instagram: 'Instagram', x: 'X', tiktok: 'TikTok' };
/** "38 profiles", "1 page" */
export const siteCount = (s: Pick<ReadSite, 'n' | 'unit'>) => `${s.n.toLocaleString('en-CA')} ${s.n === 1 ? s.unit.slice(0, -1) : s.unit}`;

export const SITE_HOSTS: Record<string, string> = { Devpost: 'devpost.com', GitHub: 'github.com', LinkedIn: 'linkedin.com', Instagram: 'instagram.com', TikTok: 'tiktok.com', Luma: 'lu.ma', Eventbrite: 'eventbrite.com', X: 'x.com', YouTube: 'youtube.com' };
/** a profile core (or the rows) says is not yours: it is left out rather than shown as "Not linked" */
export const ABSENT: ProfileState[] = ['notlinked', 'unconfirmed', 'none'];

const isRead = (a: SwarmAgent) => a.status === 'done' || a.status === 'cached';
const isLive = (a: SwarmAgent) => a.status === 'running' || a.status === 'extracting';
const RANK: Record<SwarmAgent['status'], number> = { done: 0, cached: 1, running: 2, extracting: 2, failed: 3, queued: 4 };

/** The pages read for you, one row per page (a page two agents read counts once; its most telling row is kept). */
export function ownPages(agents: readonly SwarmAgent[]): SwarmAgent[] {
  const by = new Map<string, SwarmAgent>();
  for (const a of agents) {
    // core marks agents on the people at an event you are at as ring 'event': those pages are not about you
    if (!(a.url || a.title) || a.ring === 'event') continue;
    const k = a.url ? a.url.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') : `id:${a.id}`;
    const have = by.get(k);
    if (!have || RANK[a.status] < RANK[have.status]) by.set(k, have ? { ...a, id: have.id } : a);
  }
  return [...by.values()];
}

/**
 * The sites read for you: your own profiles first, in a fixed order (only the ones that are yours), then every
 * other site with a page read or being read, the most pages first. `serverProfiles`: the statuses are core's
 * own, so a profile it says is not yours keeps none of that site's pages (they are other people's).
 */
export function readSites(agents: readonly SwarmAgent[], own: readonly Profile[], serverProfiles = false, profilesRead: Record<string, number> | null = null): ReadSite[] {
  const by = new Map<string, SwarmAgent[]>();
  for (const a of ownPages(agents)) { const k = siteLabel(a); (by.get(k) ?? by.set(k, []).get(k)!).push(a); }
  const profs = new Map(Object.entries(profilesRead ?? {}).filter(([k, v]) => NETWORKS[k] && v > 0).map(([k, v]) => [NETWORKS[k], v]));
  const site = (name: string, host: string, pages: SwarmAgent[], st: ProfileState | null): ReadSite => {
    const read = pages.filter(isRead).length, n = profs.get(name);
    return { site: name, host, pages, read, live: pages.filter(isLive).length, own: st, n: n ?? read, unit: n != null ? 'profiles' : 'pages' };
  };
  const out: ReadSite[] = [];
  const mine = new Set<string>();
  for (const p of own) {
    mine.add(p.site);
    const absent = ABSENT.includes(p.state);
    const s = site(p.site, p.host, absent && serverProfiles ? [] : by.get(p.site) ?? [], p.state);
    if (s.n + s.live === 0) continue;
    out.push(s);
  }
  // a network with profiles read for the people in your map, though none of this run's pages are on it
  for (const name of profs.keys()) if (!mine.has(name) && !by.has(name)) by.set(name, []);
  const rest = [...by].filter(([name]) => !mine.has(name)).map(([name, pages]) => site(name, SITE_HOSTS[name] ?? pages.find((a) => a.host)?.host ?? name.toLowerCase(), pages, null))
    .filter((s) => s.n + s.live > 0).sort((a, b) => b.n - a.n);
  return [...out, ...rest];
}

/** The largest of the counts that are known; null when none is. */
const largest = (...v: (number | null | undefined)[]): number | null => { const k = v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)); return k.length ? Math.max(...k) : null; };

export function runCounts(o: { swarm: Swarm | null; sites: readonly ReadSite[]; lanes?: { width: number; active: number } | null; graph?: { people: number; events: number } | null;
  /** the status stream's session totals (GET /status, the stream's status event) */
  server?: { pagesRead?: number | null; peopleFound?: number | null; eventsFound?: number | null } | null }): RunCounts {
  const run = o.swarm?.run ?? null;
  const t = o.swarm?.totals ?? null;
  const inUse = run?.inUse ?? null;
  // the server's slots in use; while it reports none but the stream shows lanes at work, the lanes
  const seen = o.lanes ? (inUse != null && (inUse > 0 || o.lanes.active === 0) ? inUse : o.lanes.active) : inUse;
  const most = [run?.peak, run?.width, o.lanes?.width, seen].filter((v): v is number => v != null && v > 0);
  // the run's agents are its lanes (maxWidth): all of them start, and each waits its turn for a model call when the GPUs are
  // shared or busy, so the count is the run's own size; how many hold a call right now is `working`
  const agents = run?.maxWidth && run.maxWidth > 0 ? Math.max(run.maxWidth, ...most) : most.length ? Math.max(...most) : null;
  return {
    agents,
    working: agents == null ? null : Math.min(agents, seen ?? 0),
    pages: largest(o.sites.reduce((n, s) => n + s.read, 0), t?.pages, o.server?.pagesRead) ?? 0,
    sites: o.sites.filter((s) => s.n > 0).length,
    people: largest(t?.people, o.server?.peopleFound, o.graph?.people),
    events: largest(t?.events, o.server?.eventsFound, o.graph?.events),
    calls: run?.modelCalls ?? null,
  };
}

const nf = (v: number) => v.toLocaleString('en-CA');
/** "64 agents", "1 page" */
export const count = (v: number, one: string, many = one + 's') => `${nf(v)} ${v === 1 ? one : many}`;
/** The run in one plain line, for labels: "64 agents · 39 pages on 12 sites · 60 people". */
export function countsLine(c: RunCounts): string {
  return [c.agents != null ? count(c.agents, 'agent') : null, `${count(c.pages, 'page')} on ${count(c.sites, 'site')}`, c.people != null ? count(c.people, 'person', 'people') : null].filter(Boolean).join(' · ');
}
