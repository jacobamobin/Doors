import { fetchPage, githubTies, linkedinTies, upsertPerson, type Handler } from '@rooms/core';

export const githubProfile: Handler = async (payload, ctx) => {
  const login = String(payload.login);
  await ctx.emit('github', `Opening ${login} on GitHub`, `https://github.com/${login}`);
  const page = await fetchPage(`https://api.github.com/users/${login}`);
  const u = JSON.parse(page.html) as { login: string; name: string | null; avatar_url: string | null; bio: string | null; blog: string | null; twitter_username: string | null; html_url: string };
  const person = await upsertPerson(
    { name: u.name || u.login, github: u.login, photoUrl: u.avatar_url, headline: u.bio, site: u.blog || null, x: u.twitter_username, confidence: 0.9 }, u.html_url);
  return { nodes: [{ kind: 'person', id: person.id }], next: [], summary: `Found ${u.name || u.login} on GitHub`, url: u.html_url };
};

/** Public GitHub relationships of the picked person (shared repos, mutual follows, small orgs) as ties; the people come into the session. */
export const githubTiesHandler: Handler = async (payload, ctx) => {
  const personId = String(payload.personId);
  await ctx.emit('github', `Reading ${String(payload.login)}'s GitHub collaborators and follows`, `https://github.com/${String(payload.login)}`);
  const r = await githubTies(personId);
  if (!r) return { nodes: [], next: [], summary: 'No GitHub account' };
  const t = r.ties;
  return { nodes: r.people.map((id) => ({ kind: 'person' as const, id })), next: [], url: `https://github.com/${r.login}`, data: r,
    summary: `GitHub: ${t.collaborator} collaborators, ${t.mutual_follow} mutual follows, ${t.same_org} org mates (${r.created} new people)${r.stoppedBy ? `; stopped by ${r.stoppedBy}` : ''}` };
};

/** Ties from the person's public LinkedIn posts (one Bright Data request, at most 10 post records; once a week per profile). */
export const linkedinTiesHandler: Handler = async (payload, ctx) => {
  const personId = String(payload.personId);
  await ctx.emit('linkedin', 'Reading people named in their LinkedIn posts', String(payload.url ?? ''));
  const r = await linkedinTies(personId);
  if (!r) return { nodes: [], next: [], summary: 'No LinkedIn profile' };
  return { nodes: r.people.map((id) => ({ kind: 'person' as const, id })), next: [], url: r.url, data: r,
    summary: r.skipped ? `LinkedIn posts: ${r.skipped}` : `LinkedIn posts: ${r.ties} people named with them in ${r.posts} posts (${r.created} new)` };
};
