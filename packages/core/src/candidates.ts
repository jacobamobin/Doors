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

/** People we already hold whose name matches (one indexed query, no network), the most connected first. Never throws. */
export async function heldCandidates(name: string): Promise<Candidate[]> {
  const out: Candidate[] = [];
  try {
    const toks = tokens(name).slice(0, 4);
    if (!toks.length) return out;
    // Anyone we hold with a public profile or a tie (not only Devpost people).
    const rows = await sql()`select p.id, p.name, p.devpost, p.github, p.photo_url, p.headline, p.source_url,
        (select coalesce(array_agg(l.url order by l.created_at), '{}') from person_links l where l.person_id = p.id and l.url is not null) as links,
        (select count(*) from edges e where e.src_id = p.id or e.dst_id = p.id)::int as ties
      from people p where not p.hidden and p.confidence >= 0.6 and lower(p.name) like any(${toks.map((t) => `%${t.replace(/[%_\\]/g, '')}%`)}::text[])
        and (p.devpost is not null or p.github is not null or exists (select 1 from person_links l where l.person_id = p.id) or exists (select 1 from edges e where e.src_id = p.id))
      order by ties desc limit 40`;
    for (const r of rows) {
      if (!nameMatches(name, r.name)) continue;
      const links = profileLinks(r.devpost, r.github, r.links as string[] | null);
      const sources = links.length ? links : /^https?:/.test(String(r.source_url)) ? [String(r.source_url)] : [];
      const id = r.devpost ? `devpost:${String(r.devpost).toLowerCase()}` : `person:${r.id}`;
      if (out.some((c) => c.id === id)) continue;
      out.push({ id, personId: r.id as string, name: r.name, photoUrl: r.photo_url, headline: r.headline, devpost: r.devpost, github: r.github, sources });
    }
  } catch { /* the table lookup is a bonus */ }
  return out;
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
  return { partial, candidates: [...found.slice(0, 6), emptyCandidate(name)] };
}
