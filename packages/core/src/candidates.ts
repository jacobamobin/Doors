import { fetchPage, searchWeb } from './fetch';
import { parseDevpostProfile } from './devpost';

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
      found.push({ id: `devpost:${u.toLowerCase()}`, name: p.name, photoUrl: p.photoUrl, headline: p.headline,
        devpost: u, github: p.github, sources: [`https://devpost.com/${u}`] });
    } catch { /* unreadable profile: skip it */ }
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
        found.push({ id: `github:${it.login.toLowerCase()}`, name: u.name, photoUrl: u.avatar_url ?? null, headline: u.bio ?? null,
          devpost: null, github: it.login, sources: [u.html_url ?? `https://github.com/${it.login}`] });
      } catch { /* skip */ }
    }
  } catch { /* GitHub unavailable or rate limited */ }

  return [...found.slice(0, 5), emptyCandidate(name)];
}
