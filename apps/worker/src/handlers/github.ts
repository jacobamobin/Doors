import { fetchPage, upsertPerson, type Handler } from '@rooms/core';

export const githubProfile: Handler = async (payload, ctx) => {
  const login = String(payload.login);
  await ctx.emit('github', `Opening ${login} on GitHub`, `https://github.com/${login}`);
  const page = await fetchPage(`https://api.github.com/users/${login}`);
  const u = JSON.parse(page.html) as { login: string; name: string | null; avatar_url: string | null; bio: string | null; blog: string | null; twitter_username: string | null; html_url: string };
  const person = await upsertPerson(
    { name: u.name || u.login, github: u.login, photoUrl: u.avatar_url, headline: u.bio, site: u.blog || null, x: u.twitter_username, confidence: 0.9 }, u.html_url);
  return { nodes: [{ kind: 'person', id: person.id }], next: [], summary: `Found ${u.name || u.login} on GitHub`, url: u.html_url };
};
