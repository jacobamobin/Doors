import { fetchPage, searchWeb } from './fetch';
import { parseDevpostProfile } from './devpost';
import { sql } from './sql';

export interface Candidate {
  id: string; name: string; photoUrl: string | null; headline: string | null;
  devpost: string | null; github: string | null; sources: string[]; empty?: true;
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

export async function resolveCandidates(
  name: string,
  deps: { search: typeof searchWeb; fetch: typeof fetchPage } = { search: searchWeb, fetch: fetchPage },
): Promise<Candidate[]> {
  const found: Candidate[] = [];
  const add = (c: Candidate) => { if (!found.some((f) => f.id === c.id || (c.devpost && f.devpost?.toLowerCase() === c.devpost.toLowerCase()))) found.push(c); };

  // A pasted profile link is a direct candidate.
  const link = name.trim().match(/^https?:\/\/(?:www\.)?(devpost\.com|github\.com)\/([A-Za-z0-9_-]{1,40})\/?$/i);
  if (link) {
    const [, host, user] = link;
    try {
      if (host.toLowerCase() === 'devpost.com') {
        const p = parseDevpostProfile((await deps.fetch(`https://devpost.com/${user}`)).html, user);
        return [{ id: `devpost:${user.toLowerCase()}`, name: p.name, photoUrl: p.photoUrl, headline: p.headline, devpost: user, github: p.github, sources: [`https://devpost.com/${user}`] }, emptyCandidate(p.name)];
      }
      const u = JSON.parse((await deps.fetch(`https://api.github.com/users/${user}`)).html);
      return [{ id: `github:${user.toLowerCase()}`, name: u.name || user, photoUrl: u.avatar_url ?? null, headline: u.bio ?? null, devpost: null, github: user, sources: [`https://github.com/${user}`] }, emptyCandidate(u.name || user)];
    } catch { return [emptyCandidate(name.slice(0, 80))]; }
  }

  // People we have already read about (no network).
  try {
    const toks = tokens(name).slice(0, 4);
    if (toks.length) {
      const rows = await sql()`select name, devpost, github, photo_url, headline from people
        where not hidden and devpost is not null and confidence >= 0.8 and lower(name) like any(${toks.map((t) => `%${t.replace(/[%_\\]/g, '')}%`)}::text[]) limit 40`;
      for (const r of rows) if (nameMatches(name, r.name)) add({ id: `devpost:${String(r.devpost).toLowerCase()}`, name: r.name, photoUrl: r.photo_url, headline: r.headline, devpost: r.devpost, github: r.github, sources: [`https://devpost.com/${r.devpost}`] });
    }
  } catch { /* the table lookup is a bonus */ }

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

  return [...found.slice(0, 5), emptyCandidate(name)];
}
