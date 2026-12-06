// Ties from public GitHub relationships (GitHub REST API; GITHUB_TOKEN when set, else unauthenticated within its 60/hour limit).
// For one person with a GitHub login:
//   collaborator  both contribute to a small repo (30 contributors or fewer): one of theirs, or one they contributed to  (strongest)
//   mutual_follow they follow each other
//   same_org      both public members of a small GitHub organisation (50 public members or fewer)
//   follows       one follows the other (stored for ranking; never makes someone known, and never creates a person)
// A GitHub account is matched to someone we hold only by their own GitHub link (people.github or a person_links github row);
// otherwise a new person is created from the GitHub account (its name, avatar and bio), source github.com/<login>. Bots are skipped.
import { sql } from './sql';
import { addEdge, forgetGraphs, upsertPerson } from './db';

export type GithubTieKind = 'collaborator' | 'mutual_follow' | 'same_org' | 'follows';
export interface GithubTiesResult { login: string; calls: number; rateLeft: number | null; ties: Record<GithubTieKind, number>; created: number; matched: number; people: string[]; stoppedBy: string | null; examples: { personId: string; login: string; kind: GithubTieKind; evidence: string }[] }

type Json = Record<string, unknown>;
type Account = { login: string; avatar_url?: string | null; type?: string };
const SMALL_REPO = 30, SMALL_ORG = 50;
const isBot = (a: Account) => a.type === 'Bot' || /\[bot\]$|-bot$|^dependabot|^renovate|^github-actions/i.test(a.login);

/** Collects the person's GitHub ties (pure over `gh`, for tests): which accounts, which kind, and the evidence. */
export async function collectGithubTies(login: string, gh: (path: string) => Promise<unknown | null>): Promise<Map<string, { kind: GithubTieKind; evidence: string; url: string; avatar: string | null }>> {
  const me = login.toLowerCase();
  const out = new Map<string, { kind: GithubTieKind; evidence: string; url: string; avatar: string | null }>();
  const rank: Record<GithubTieKind, number> = { collaborator: 3, mutual_follow: 2, same_org: 1, follows: 0 };
  const put = (a: Account, kind: GithubTieKind, evidence: string, url: string) => {
    const k = a.login.toLowerCase();
    if (k === me || isBot(a)) return;
    const cur = out.get(k);
    if (!cur || rank[kind] > rank[cur.kind]) out.set(k, { kind, evidence, url, avatar: a.avatar_url ?? null });
  };
  const list = (v: unknown) => (Array.isArray(v) ? (v as Account[]).filter((x) => typeof x?.login === 'string') : []);

  // Repos: their own (not forks, most recently pushed first) and small repos they pushed to or opened pull requests on.
  const repos = await gh(`/users/${login}/repos?type=owner&sort=pushed&per_page=100`);
  const own = (Array.isArray(repos) ? (repos as Json[]) : []).filter((r) => !r.fork).slice(0, 10).map((r) => String(r.full_name));
  const events = (await gh(`/users/${login}/events/public?per_page=100`)) as Json[] | null;
  const theirs = [...new Set((Array.isArray(events) ? events : []).filter((e) => ['PushEvent', 'PullRequestEvent'].includes(String(e.type)))
    .map((e) => String((e.repo as Json)?.name ?? '')).filter((n) => n && n.split('/')[0].toLowerCase() !== me))].slice(0, 6);
  for (const full of [...own, ...theirs]) {
    const cs = list(await gh(`/repos/${full}/contributors?per_page=${SMALL_REPO + 1}`));
    if (!cs.length || cs.length > SMALL_REPO || !cs.some((c) => c.login.toLowerCase() === me)) continue;
    for (const c of cs) put(c, 'collaborator', `Both contribute to ${full} on GitHub`, `https://github.com/${full}/graphs/contributors`);
  }
  // Follows: mutual is a tie; one way is kept for ranking only.
  const followers = list(await gh(`/users/${login}/followers?per_page=100`));
  const following = list(await gh(`/users/${login}/following?per_page=100`));
  const fset = new Set(following.map((a) => a.login.toLowerCase()));
  for (const a of followers) {
    if (fset.has(a.login.toLowerCase())) put(a, 'mutual_follow', `You follow each other on GitHub`, `https://github.com/${login}?tab=followers`);
    else put(a, 'follows', `Follows you on GitHub`, `https://github.com/${login}?tab=followers`);
  }
  for (const a of following) if (!followers.some((f) => f.login.toLowerCase() === a.login.toLowerCase())) put(a, 'follows', `You follow them on GitHub`, `https://github.com/${login}?tab=following`);
  // Organisations: small ones only (a university or a big company is not a tie).
  for (const o of list(await gh(`/users/${login}/orgs`)).slice(0, 4)) {
    const ms = list(await gh(`/orgs/${o.login}/public_members?per_page=${SMALL_ORG + 1}`));
    if (ms.length > SMALL_ORG) continue;
    for (const m of ms) put(m, 'same_org', `Both public members of ${o.login} on GitHub`, `https://github.com/orgs/${o.login}/people`);
  }
  return out;
}

/** Reads the person's public GitHub relationships and writes them as ties (see the header). Returns counts and the people now tied. */
export async function githubTies(personId: string, o: { maxCalls?: number; fetchImpl?: typeof fetch } = {}): Promise<GithubTiesResult | null> {
  const db = sql();
  const [p] = await db`select id, github from people where id = ${personId} and not hidden`;
  if (!p?.github) return null;
  const login = String(p.github);
  const max = o.maxCalls ?? Number(process.env.GITHUB_TIES_MAX_CALLS ?? 40);
  const f = o.fetchImpl ?? fetch;
  const res: GithubTiesResult = { login, calls: 0, rateLeft: null, ties: { collaborator: 0, mutual_follow: 0, same_org: 0, follows: 0 }, created: 0, matched: 0, people: [], stoppedBy: null, examples: [] };
  const cache = new Map<string, unknown>();
  const gh = async (path: string): Promise<unknown | null> => {
    if (cache.has(path)) return cache.get(path);
    if (res.calls >= max) { res.stoppedBy = `call budget (${max})`; return null; }
    if (res.rateLeft != null && res.rateLeft < 3) { res.stoppedBy = 'GitHub rate limit'; return null; }
    res.calls++;
    try {
      const r = await f(`https://api.github.com${path}`, { headers: { 'user-agent': 'rooms-ties', accept: 'application/vnd.github+json', ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) }, signal: AbortSignal.timeout(15_000) });
      const left = r.headers.get('x-ratelimit-remaining');
      if (left != null) res.rateLeft = Number(left);
      const v = r.ok ? await r.json() : null;
      cache.set(path, v);
      return v;
    } catch { cache.set(path, null); return null; }
  };
  const ties = await collectGithubTies(login, gh);
  const logins = [...ties.keys()];
  if (!logins.length) return res;
  // Who we already hold, by their own GitHub link only.
  const held = new Map<string, string>();
  for (const r of await db`select lower(github) l, id from people where not hidden and lower(github) = any(${logins}::text[])
      union select lower(handle) l, person_id id from person_links where platform = 'github' and lower(handle) = any(${logins}::text[])`) if (!held.has(r.l as string)) held.set(r.l as string, r.id as string);
  // Strongest first, so profile reads (names and bios for new people) go to the ties that matter while the budget lasts.
  const order: GithubTieKind[] = ['collaborator', 'mutual_follow', 'same_org', 'follows'];
  for (const [lg, t] of [...ties].sort((a, b) => order.indexOf(a[1].kind) - order.indexOf(b[1].kind))) {
    let id = held.get(lg) ?? null;
    if (id) res.matched++;
    else {
      if (t.kind === 'follows') continue; // a one-way follow never creates a person
      const u = (await gh(`/users/${lg}`)) as Json | null;
      if (u && u.type === 'Bot') continue;
      const person = await upsertPerson({ name: String(u?.name || u?.login || lg).slice(0, 120), github: String(u?.login ?? lg), photoUrl: (u?.avatar_url as string | null) ?? t.avatar,
        headline: typeof u?.bio === 'string' ? u.bio.slice(0, 160) : null, site: typeof u?.blog === 'string' && u.blog ? u.blog : null, confidence: 0.8 }, `https://github.com/${u?.login ?? lg}`);
      id = person.id; res.created++;
    }
    if (id === personId) continue;
    await addEdge({ src: { kind: 'person', id: personId }, dst: { kind: 'person', id }, kind: t.kind, evidence: t.evidence, sourceUrl: t.url, confidence: t.kind === 'collaborator' ? 0.9 : t.kind === 'mutual_follow' ? 0.8 : t.kind === 'same_org' ? 0.7 : 0.5 });
    res.ties[t.kind]++;
    if (t.kind !== 'follows') res.people.push(id);
    if (res.examples.length < 6 && t.kind !== 'follows') res.examples.push({ personId: id, login: lg, kind: t.kind, evidence: t.evidence });
  }
  forgetGraphs();
  return res;
}
