import { fetchPage, searchWeb } from './fetch';
import { parseDevpostProfile } from './devpost';
import { sql } from './sql';

export interface Candidate {
  id: string; name: string; photoUrl: string | null; headline: string | null;
  devpost: string | null; github: string | null; sources: string[]; empty?: true;
  /** A person we already hold (picked as that row, never a new one). */
  personId?: string;
}

export const normName = (n: string) => n.trim().toLowerCase().replace(/\s+/g, ' ');
const NOT_USERS = new Set(['software', 'hackathons', 'users', 'settings', 'search', 'challenges', 'portfolio', 'about', 'jobs', 'blog', 'info']);
const tokens = (s: string) => normName(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const nameMatches = (query: string, candidate: string) => {
  const c = new Set(tokens(candidate));
  return tokens(query).every((t) => c.has(t));
};

export const emptyCandidate = (name: string): Candidate => ({
  id: 'empty', name, photoUrl: null, headline: 'None of these — start from just my name', devpost: null, github: null, sources: [], empty: true,
});

/**
 * Every profile we hold for a person, for their candidate card: Devpost and GitHub first, then their other linked profiles (LinkedIn, X,
 * Instagram, a personal site...) in the order they were linked. One per page: the same address with or without www or a trailing slash counts once.
 */
export function profileLinks(devpost: string | null, github: string | null, links: readonly (string | null)[] | null): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const key = (u: string) => u.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  for (const u of [devpost ? `https://devpost.com/${devpost}` : null, github ? `https://github.com/${github}` : null, ...(links ?? [])]) {
    if (!u || !/^https?:\/\//i.test(u) || seen.has(key(u))) continue;
    seen.add(key(u));
    out.push(u);
  }
  return out.slice(0, 8);
}

/**
 * Card text from a profile: markdown taken out (a GitHub bio or README line such as "# Hi, I'm Omid 👋" reads "Hi, I'm Omid 👋"),
 * whitespace collapsed, cut at a word near `max` characters. Empty gives null.
 */
export function cardText(s: string | null | undefined, max = 140): string | null {
  if (!s) return null;
  const t = String(s)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')            // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')          // links keep their text
    .replace(/<[^>]+>/g, ' ')                         // html tags
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '') // headings, quotes, list markers
    .replace(/(\*\*|__|~~|`{1,3})/g, '')              // bold, strike, code
    .replace(/(^|\s)[*_](\S[^*_]*\S|\S)[*_](?=\s|$|[.,!?])/g, '$1$2') // *italic* / _italic_
    .replace(/^[\s\-=*_]{3,}$/gm, ' ')                // rules
    .replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if ([...t].length <= max) return t;
  const cut = [...t].slice(0, max).join('');
  return `${cut.replace(/\s+\S*$/, '') || cut}…`;
}

/** The event a deployment runs at (HackAI Toronto @ StanHQ): people tied to it come first in the picker. Same id as briefing HOME_EVENT. */
/** Evidence a session writes for its own visitor (same as sessions.ts SESSION_EVIDENCE; kept here so this file has no import cycle). */
const SESSION_EVIDENCE = ['You added this event', "You're here now"];
const HOME_EVENT_ID = process.env.SWARM_EVENT_ID ?? '2ea644e0-23f8-49e1-876c-5641d199fbf1';
/** "HackAI Toronto @ StanHQ" -> "HackAI Toronto"; "Toronto Dinner with Stan Engineers | Stan" -> "Toronto Dinner with Stan Engineers". */
export const shortEventName = (n: string): string => {
  const cut = n.split(/\s+(?:@|\||·|–|—|-)\s+/)[0].trim();
  return cut.length >= 6 ? cut : n.trim();
};
/** A held person's card line: their stated role, then the event they are tied to ("Head of Engineering @ Stan · HackAI Toronto"). */
export function heldSubtitle(headline: string | null | undefined, eventName: string | null | undefined, eventStart: Date | string | null = null, home = false, now = Date.now()): string | null {
  // an earlier edition says its year, so "HackAI Toronto" alone always means the one on now
  const yr = eventStart ? new Date(eventStart).getUTCFullYear() : NaN;
  const ev = eventName ? `${shortEventName(eventName)}${!home && Number.isFinite(yr) && yr < new Date(now).getUTCFullYear() && !/\b(?:19|20)\d\d\b/.test(shortEventName(eventName)) ? ` ${yr}` : ''}` : null;
  let h = cardText(headline, 90);
  // a bare place ("toronto") says less than the event they were at
  if (h && ev && isPlaceOnly(h)) h = null;
  return [h, ev].filter(Boolean).join(' · ') || null;
}
const isPlaceOnly = (s: string) => /^[\p{L}\s,.'-]+$/u.test(s) && s.split(/\s+/).length <= 5 && /\b(?:toronto|ontario|canada|waterloo|markham|mississauga|brampton|scarborough|ottawa|montr[eé]al|vancouver|gta|usa|united states|new york|san francisco|bay area)\b/i.test(s);

export interface HeldRow { id: string; name: string; devpost: string | null; github: string | null; photo_url: string | null; headline: string | null; source_url: string | null; links: string[] | null; ties: number; ev_name: string | null; ev_home: boolean; ev_start?: Date | string | null }
/** Order of held people for a name: tied to the home event first, then tied to any event, then the most connected. Pure. */
export function rankHeld<T extends Pick<HeldRow, 'ties' | 'ev_name' | 'ev_home'>>(rows: T[]): T[] {
  return [...rows].sort((a, b) => Number(b.ev_home) - Number(a.ev_home) || Number(!!b.ev_name) - Number(!!a.ev_name) || b.ties - a.ties);
}
/** Held rows as cards: one card per person row (same-name people stay separate cards; nothing is merged by name). Pure. */
export function heldCards(name: string, rows: HeldRow[]): Candidate[] {
  const out: Candidate[] = [];
  for (const r of rankHeld(rows)) {
    if (!nameMatches(name, r.name)) continue;
    const links = profileLinks(r.devpost, r.github, r.links);
    const sources = links.length ? links : /^https?:/.test(String(r.source_url)) ? [String(r.source_url)] : [];
    const id = r.devpost ? `devpost:${String(r.devpost).toLowerCase()}` : `person:${r.id}`;
    if (out.some((c) => c.id === id)) continue;
    out.push({ id, personId: r.id, name: r.name, photoUrl: r.photo_url, headline: heldSubtitle(r.headline, r.ev_name, r.ev_start ?? null, r.ev_home), devpost: r.devpost, github: r.github, sources });
  }
  return out;
}

/**
 * People we already hold whose name matches (one indexed query, no network): those tied to the home event (HackAI) first, then anyone
 * tied to an event, then the most connected. Every token of the typed name must be in theirs ("Ricky Patel" never lists every Patel).
 * Never throws.
 */
export async function heldCandidates(name: string): Promise<Candidate[]> {
  try {
    const toks = tokens(name).slice(0, 4);
    if (!toks.length) return [];
    // Anyone we hold with a public profile or a tie (not only Devpost people).
    const rows = await sql()<HeldRow[]>`select p.id, p.name, p.devpost, p.github, p.photo_url, p.headline, p.source_url,
        (select coalesce(array_agg(l.url order by l.created_at), '{}') from person_links l where l.person_id = p.id and l.url is not null) as links,
        (select count(*) from edges e where e.src_id = p.id or e.dst_id = p.id)::int as ties,
        ev.name as ev_name, ev.starts_at as ev_start, coalesce(ev.home, false) as ev_home
      from people p
      left join lateral (
        select coalesce(w.name, x.name) as name, coalesce(w.starts_at, x.starts_at) as starts_at, (coalesce(x.merged_into, x.id) = ${HOME_EVENT_ID}::uuid) as home
        from edges e join events x on x.id = e.dst_id left join events w on w.id = x.merged_into
        where e.src_id = p.id and e.dst_kind = 'event' and not e.hidden and e.kind in ('hosted', 'attended', 'role_at') and e.evidence <> all(${SESSION_EVIDENCE}::text[])
        order by (coalesce(x.merged_into, x.id) = ${HOME_EVENT_ID}::uuid) desc, (e.kind = 'hosted') desc, coalesce(w.starts_at, x.starts_at) desc nulls last limit 1) ev on true
      where not p.hidden and p.confidence >= 0.6 and lower(p.name) like all(${toks.map((t) => `%${t.replace(/[%_\\]/g, '')}%`)}::text[])
        -- a public profile or a public tie: a name typed into an earlier session (its only edges "You added this event" / "You're here now") is never offered
        and (p.devpost is not null or p.github is not null or exists (select 1 from person_links l where l.person_id = p.id)
          or exists (select 1 from edges e where e.src_id = p.id and not e.hidden and e.evidence <> all(${SESSION_EVIDENCE}::text[])))
      order by coalesce(ev.home, false) desc, (ev.name is not null) desc, ties desc limit 40`;
    return heldCards(name, rows.map((r) => ({ ...r, ties: Number(r.ties) })));
  } catch { return []; /* the table lookup is a bonus */ }
}

/** heldCandidates, kept a few seconds per name: the picker's polls, the stream and the pick all ask for the same name. */
const HELD_TTL_MS = 4000;
const heldCache = new Map<string, { at: number; p: Promise<Candidate[]> }>();
export function heldCandidatesSoon(name: string): Promise<Candidate[]> {
  const k = normName(name);
  const hit = heldCache.get(k);
  if (hit && Date.now() - hit.at < HELD_TTL_MS) return hit.p;
  const p = heldCandidates(name);
  heldCache.set(k, { at: Date.now(), p });
  if (heldCache.size > 300) for (const key of heldCache.keys()) { heldCache.delete(key); if (heldCache.size <= 150) break; }
  return p;
}

/**
 * The picker's list: people we hold first (in their own order), then the web lookup's cards that are not one of them (same Devpost or
 * GitHub login, or the same id), at most `max` people, then "None of these". Card text is plain (no markdown). Pure.
 */
export function mergeHeld(name: string, held: Candidate[], found: Candidate[], max = 6): Candidate[] {
  const out: Candidate[] = [];
  const same = (a: Candidate, b: Candidate) => a.id === b.id || (!!a.personId && a.personId === b.personId)
    || (!!a.devpost && a.devpost.toLowerCase() === b.devpost?.toLowerCase()) || (!!a.github && a.github.toLowerCase() === b.github?.toLowerCase());
  for (const c of [...held, ...found]) {
    if (c.empty || out.some((o) => same(o, c))) continue;
    out.push({ ...c, headline: cardText(c.headline) });
    if (out.length >= max) break;
  }
  return [...out, emptyCandidate(found.find((c) => c.empty)?.name ?? name)];
}

export async function resolveCandidates(
  name: string,
  deps: { search: typeof searchWeb; fetch: typeof fetchPage } = { search: searchWeb, fetch: fetchPage },
): Promise<Candidate[]> {
  return (await resolveCandidatesTimed(name, deps, Infinity)).candidates;
}

/**
 * The candidates for a name within `budgetMs` (default 10 s): people we already hold first (no network), then Devpost and GitHub side by side.
 * At the budget it returns what was found so far with partial: true (the page says it is still looking rather than waiting longer).
 */
export async function resolveCandidatesTimed(
  name: string,
  deps: { search: typeof searchWeb; fetch: typeof fetchPage } = { search: searchWeb, fetch: fetchPage },
  budgetMs = Number(process.env.CANDIDATE_BUDGET_MS ?? 10_000),
): Promise<{ candidates: Candidate[]; partial: boolean }> {
  const found: Candidate[] = [];
  const add = (c: Candidate) => { if (!found.some((f) => f.id === c.id || (c.devpost && f.devpost?.toLowerCase() === c.devpost.toLowerCase()))) found.push(c); };

  // A pasted profile link is a direct candidate.
  const link = name.trim().match(/^https?:\/\/(?:www\.)?(devpost\.com|github\.com)\/([A-Za-z0-9_-]{1,40})\/?$/i);
  if (link) {
    const [, host, user] = link;
    try {
      if (host.toLowerCase() === 'devpost.com') {
        const p = parseDevpostProfile((await deps.fetch(`https://devpost.com/${user}`)).html, user);
          return { partial: false, candidates: [{ id: `devpost:${user.toLowerCase()}`, name: p.name, photoUrl: p.photoUrl, headline: p.headline, devpost: user, github: p.github, sources: [`https://devpost.com/${user}`] }, emptyCandidate(p.name)] };
      }
      const u = JSON.parse((await deps.fetch(`https://api.github.com/users/${user}`)).html);
      return { partial: false, candidates: [{ id: `github:${user.toLowerCase()}`, name: u.name || user, photoUrl: u.avatar_url ?? null, headline: u.bio ?? null, devpost: null, github: user, sources: [`https://github.com/${user}`] }, emptyCandidate(u.name || user)] };
    } catch { return { partial: false, candidates: [emptyCandidate(name.slice(0, 80))] }; }
  }

  // People we have already read about (no network).
  for (const c of await heldCandidates(name)) add(c);

  const devpostPath = async () => {
  // Devpost: profile URLs from search, plus "@username" handles that appear next to the name in snippets.
  const usernames = new Set<string>();
  try {
    const hits = await deps.search(`site:devpost.com "${name}"`, 8);
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const h of hits) {
      const m = h.url.match(/^https?:\/\/devpost\.com\/([^/?#]+)/i);
      if (m && !NOT_USERS.has(m[1].toLowerCase())) usernames.add(m[1]);
      for (const hm of `${h.title} ${h.snippet}`.matchAll(new RegExp(`${esc}\\s*[—–-]\\s*@([\\w-]+)`, 'gi'))) usernames.add(hm[1]);
    }
  } catch { /* search failed: fall through to the empty candidate */ }

  for (const u of [...usernames].slice(0, 5)) {
    try {
      const page = await deps.fetch(`https://devpost.com/${u}`);
      const p = parseDevpostProfile(page.html, u);
      if (!nameMatches(name, p.name)) continue;
      add({ id: `devpost:${u.toLowerCase()}`, name: p.name, photoUrl: p.photoUrl, headline: p.headline,
        devpost: u, github: p.github, sources: [`https://devpost.com/${u}`] });
    } catch { /* unreadable profile: skip it */ }
  }

  // Derived Devpost handles (firstlast, first-last) when the search found fewer than two people.
  if (found.length < 2) {
    const tk = tokens(name);
    if (tk.length >= 2) {
      const f = tk[0], l = tk[tk.length - 1];
      for (const u of [`${f}${l}`, `${f}-${l}`, `${f}${l[0]}`].filter((x) => !found.some((c) => c.devpost?.toLowerCase() === x))) {
        try {
          const p = parseDevpostProfile((await deps.fetch(`https://devpost.com/${u}`)).html, u);
          if (nameMatches(name, p.name) || tokens(p.name).some((t) => t.startsWith(f))) add({ id: `devpost:${u}`, name: p.name, photoUrl: p.photoUrl, headline: p.headline, devpost: u, github: p.github, sources: [`https://devpost.com/${u}`] });
        } catch { /* no such profile */ }
      }
    }
  }

  };
  const githubPath = async () => {
  // GitHub: top 3 by full name. A hit folds into a Devpost candidate that links the same login.
  try {
    const q = encodeURIComponent(`${name} in:fullname`);
    const page = await deps.fetch(`https://api.github.com/search/users?q=${q}&per_page=3`);
    const items = (JSON.parse(page.html).items ?? []) as { login: string }[];
    for (const it of items.slice(0, 3)) {
      if (found.some((c) => c.github?.toLowerCase() === it.login.toLowerCase())) continue;
      try {
        const u = JSON.parse((await deps.fetch(`https://api.github.com/users/${it.login}`)).html);
        if (!u.name || !nameMatches(name, u.name)) continue;
        add({ id: `github:${it.login.toLowerCase()}`, name: u.name, photoUrl: u.avatar_url ?? null, headline: u.bio ?? null,
          devpost: null, github: it.login, sources: [u.html_url ?? `https://github.com/${it.login}`] });
      } catch { /* skip */ }
    }
  } catch { /* GitHub unavailable or rate limited */ }
  };
  // Devpost and GitHub side by side, within the budget; whatever is found by then is returned.
  let partial = false;
  const all = Promise.all([devpostPath().catch(() => undefined), githubPath().catch(() => undefined)]);
  if (Number.isFinite(budgetMs)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    partial = await Promise.race([all.then(() => false), new Promise<boolean>((r) => { timer = setTimeout(() => r(true), budgetMs); })]);
    clearTimeout(timer);
  } else await all;
  return { partial, candidates: [...found.slice(0, 6).map((c) => ({ ...c, headline: cardText(c.headline) })), emptyCandidate(name)] };
}
