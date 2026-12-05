import {
  addEdge, fetchPage, findPersonByNameRole, parseDevpostGallery, parseDevpostHackathon, parseDevpostProfile, parseDevpostProject,
  safeTitle, sql, upsertEvent, upsertPerson, type Handler, type JobSpec, type NodeRef,
} from '@rooms/core';
import { geocode } from './geocode';

const profileJob = (u: string): JobSpec => ({ kind: 'devpost_profile', key: u.toLowerCase(), payload: { username: u } });
const projectJob = (s: string): JobSpec => ({ kind: 'devpost_project', key: s, payload: { slug: s } });
const hackathonJob = (s: string): JobSpec => ({ kind: 'devpost_hackathon', key: s, payload: { subdomain: s } });

export const devpostProfile: Handler = async (payload, ctx) => {
  const username = String(payload.username);
  const url = `https://devpost.com/${username}`;
  await ctx.emit('devpost', `Opening ${username}'s Devpost profile`, url);
  const page = await fetchPage(url);
  const p = parseDevpostProfile(page.html, username);
  if (p.projectSlugs.length) await ctx.emit('devpost', `Reading ${p.name.split(' ')[0]}'s Devpost projects`, url);
  const person = await upsertPerson(
    { name: p.name, devpost: username, photoUrl: p.photoUrl, headline: p.headline, github: p.github, x: p.x, site: p.site, confidence: 0.95 }, url);
  const next: JobSpec[] = p.projectSlugs.map(projectJob);
  if (p.github) next.push({ kind: 'github_profile', key: p.github.toLowerCase(), payload: { login: p.github } });
  return { nodes: [{ kind: 'person', id: person.id }], next, summary: p.projectSlugs.length ? `${p.name.split(' ')[0]}'s Devpost: ${p.projectSlugs.length} ${p.projectSlugs.length === 1 ? 'project' : 'projects'} to read` : `Found ${p.name.split(' ')[0]} on Devpost`, url };
};

export const devpostProject: Handler = async (payload, ctx) => {
  const slug = String(payload.slug);
  const url = `https://devpost.com/software/${slug}`;
  await ctx.emit('devpost', `Opening Devpost project ${slug.replace(/-[a-z0-9]{5,6}$/, '').replace(/-/g, ' ')}`, url);
  const page = await fetchPage(url);
  const pr = parseDevpostProject(page.html, slug);
  pr.title = safeTitle(pr.title);
  await ctx.emit('devpost', `Reading ${pr.title} on Devpost`, url);

  const people = [];
  for (const t of pr.teammates) people.push(await upsertPerson({ name: t.name, devpost: t.username, photoUrl: t.photoUrl, confidence: 0.9 }, url));
  const nodes: NodeRef[] = people.map((p) => ({ kind: 'person', id: p.id }));

  for (let i = 0; i < people.length; i++)
    for (let j = i + 1; j < people.length; j++)
      await addEdge({ src: nodes[i], dst: nodes[j], kind: 'teammate', evidence: `Built "${pr.title}" together`, sourceUrl: url, confidence: 0.95 });

  for (const h of pr.hackathons) {
    const ev = await upsertEvent({ name: h.name, kind: 'hackathon', url: `https://${h.subdomain}.devpost.com/`, startsAt: null, endsAt: null, lat: null, lng: null, placeId: null });
    nodes.push({ kind: 'event', id: ev.id });
    for (const p of people)
      await addEdge({ src: { kind: 'person', id: p.id }, dst: { kind: 'event', id: ev.id }, kind: 'attended', evidence: `Submitted "${pr.title}" to ${h.name}`, sourceUrl: url, confidence: 0.95 });
  }
  const next: JobSpec[] = [...pr.teammates.map((t) => profileJob(t.username)), ...pr.hackathons.map((h) => hackathonJob(h.subdomain))];
  return { nodes, next, summary: `${pr.title}: found ${people.length} ${people.length === 1 ? 'teammate' : 'teammates'}${pr.hackathons.length ? ` and ${pr.hackathons.length} ${pr.hackathons.length === 1 ? 'hackathon' : 'hackathons'}` : ''}`, url };
};

export const devpostHackathon: Handler = async (payload, ctx) => {
  const sub = String(payload.subdomain);
  const url = `https://${sub}.devpost.com/`;
  await ctx.emit('devpost', `Opening hackathon ${sub}`, url);
  const page = await fetchPage(url);
  const h = parseDevpostHackathon(page.html, sub);
  await ctx.emit('devpost', `Reading ${h.name} on Devpost`, url);
  const geo = h.location ? await geocode(h.location).catch(() => null) : null;
  const ev = await upsertEvent({ name: h.name, kind: 'hackathon', url, startsAt: h.startsAt, endsAt: h.endsAt, lat: geo?.lat ?? null, lng: geo?.lng ?? null, placeId: geo?.placeId ?? null });

  if (h.participantsCount != null) await sql()`update events set attendee_count = ${h.participantsCount} where id = ${ev.id}`;

  // Named judges are public roles stated by the page itself.
  const judgeNodes: NodeRef[] = [];
  for (const j of h.judges.filter((x) => !/judging|judges|mentor|panel|committee|\btb[ad]\b|organi[sz]er|sponsor|team\b/i.test(x.name) && x.name.includes(' '))) {
    // The same named person with the same stated role elsewhere (e.g. a Luma host) is the same person.
    const person = (await findPersonByNameRole(j.name, j.title)) ?? await upsertPerson({ name: j.name, photoUrl: j.photoUrl, headline: j.title, publicRole: j.title ? `Judge: ${j.title}` : 'Judge', confidence: 0.8 }, url);
    await addEdge({ src: { kind: 'person', id: person.id }, dst: { kind: 'event', id: ev.id }, kind: 'role_at', evidence: `Judge at ${h.name}${j.title ? `: ${j.title}` : ''}`, sourceUrl: url, confidence: 0.9 });
    judgeNodes.push({ kind: 'person', id: person.id });
  }

  const slugs = new Set<string>();
  for (let n = 1; n <= 3; n++) {
    const gurl = `${url}project-gallery?page=${n}`;
    await ctx.emit('devpost', `Reading the ${h.name} project gallery, page ${n}`, gurl);
    let g;
    try { g = parseDevpostGallery((await fetchPage(gurl)).html); } catch (e) { if (n === 1) throw e; break; }
    g.projectSlugs.forEach((s) => slugs.add(s));
    if (!g.hasNext) break;
  }
  return { nodes: [{ kind: 'event', id: ev.id }, ...judgeNodes], next: [...slugs].slice(0, payload.full ? 24 : 3).map((s) => ({ ...projectJob(s), depthStep: 0 })), summary: slugs.size === 0 ? '' : `${h.name}: found ${slugs.size} gallery ${slugs.size === 1 ? 'project' : 'projects'}${geo ? ' and placed it on the map' : ''}`, url };
};
