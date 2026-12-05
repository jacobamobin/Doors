import { addEdge, extract, fetchPage, sql, upsertEvent, upsertPerson, z, type Handler, type NodeRef } from '@rooms/core';

const schema = z.object({
  people: z.array(z.object({ name: z.string(), role: z.string().nullable(), org: z.string().nullable(), profileUrl: z.string().nullable() })),
  events: z.array(z.object({ name: z.string(), date: z.string().nullable(), url: z.string().nullable() })),
  orgs: z.array(z.object({ name: z.string(), url: z.string().nullable() })),
});

function keysFromUrl(u: string | null) {
  if (!u) return null;
  const dp = u.match(/^https?:\/\/devpost\.com\/([^/?#]+)\/?$/i);
  if (dp && !['software', 'hackathons'].includes(dp[1].toLowerCase())) return { devpost: dp[1] };
  const gh = u.match(/^https?:\/\/(?:www\.)?github\.com\/([^/?#]+)\/?$/i);
  if (gh) return { github: gh[1] };
  return /^https?:\/\//.test(u) ? { site: u } : null;
}

/** payload: { url, placeId? } — placeId marks a place-research page, where stated roles become public roles. */
export const webPage: Handler = async (payload, ctx) => {
  const url = String(payload.url);
  const placeId = typeof payload.placeId === 'string' ? payload.placeId : null;
  await ctx.emit('web', `Reading ${new URL(url).host.replace(/^www\./, '')}: ${url.replace(/^https?:\/\/[^/]+/, '').slice(0, 50) || '/'}`, url);
  const page = await fetchPage(url);
  const out = await extract(schema,
    'Extract the people (name, role, organisation, and a link to their own profile if the page gives one), the events (with date and link) and the organisations that this page is about. Set a person\'s role only if the page states it explicitly (a title, "founder", "judge" with a title); otherwise null. Do not include sponsors, customers, testimonial authors or generic navigation text as people.',
    `${page.title}\n\n${page.markdown}`);
  const nodes: NodeRef[] = [];
  const placeName = placeId ? ((await sql()`select name from places where id = ${placeId}`)[0]?.name as string | undefined) ?? '' : '';
  const sq = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const p of out.people) {
    // A place-research page only yields people with a stated role at that place.
    if (placeId && (!p.role || (p.org && !sq(p.org).includes(sq(placeName))))) continue;
    const keys = keysFromUrl(p.profileUrl);
    if (!keys && !(placeId && p.role)) continue; // no profile link: skip, unless a stated role at a researched place
    // On a place-research page, a named person we already hold a role for at this place is that person, not a new one.
    const known = !keys && placeId
      ? (await sql()`select p.id from people p join edges e on e.src_id = p.id where e.dst_id = ${placeId} and lower(p.name) = lower(${p.name}) and p.hidden = false limit 1`)[0]
      : null;
    if (known) {
      nodes.push({ kind: 'person', id: known.id as string });
      if (p.role) await addEdge({ src: { kind: 'person', id: known.id as string }, dst: { kind: 'place', id: placeId! }, kind: 'role_at', evidence: `${p.role}${p.org ? ` at ${p.org}` : ''}`, sourceUrl: url, confidence: 0.8 });
      continue;
    }
    const person = await upsertPerson({ name: p.name, ...keys, ...(placeId && p.role ? { publicRole: p.role } : {}), headline: p.role, confidence: keys ? 0.8 : 0.7 }, url);
    nodes.push({ kind: 'person', id: person.id });
    if (placeId && p.role)
      await addEdge({ src: { kind: 'person', id: person.id }, dst: { kind: 'place', id: placeId }, kind: 'role_at', evidence: `${p.role}${p.org ? ` at ${p.org}` : ''}`, sourceUrl: url, confidence: 0.75 });
  }
  for (const e of out.events) {
    if (!e.url || !/^https?:\/\//.test(e.url)) continue;
    const d = e.date ? new Date(e.date) : null;
    const ev = await upsertEvent({ name: e.name, kind: 'other', url: e.url, startsAt: d && !Number.isNaN(+d) ? d.toISOString() : null, endsAt: null, lat: null, lng: null, placeId: null });
    nodes.push({ kind: 'event', id: ev.id });
  }
  return { nodes, next: [], summary: `Read ${(page.title.slice(0, 40) || url)}: found ${nodes.filter((n) => n.kind === 'person').length} ${nodes.filter((n) => n.kind === 'person').length === 1 ? 'person' : 'people'} and ${nodes.filter((n) => n.kind === 'event').length} ${nodes.filter((n) => n.kind === 'event').length === 1 ? 'event' : 'events'}`, url };
};
