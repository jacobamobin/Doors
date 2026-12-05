import { sql, addEdge, fetchPage, parseLumaEvent, upsertEvent, upsertPerson, upsertPlace, type Handler, type JobSpec, type NodeRef } from '@rooms/core';

/** Luma pages that are the same event as a Devpost hackathon page (Luma does not link the subdomain). */
const DEVPOST_FOR_LUMA: Record<string, string> = { hackaistan: 'hackai-toronto' };

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const orgOf = (headline: string | null | undefined) => headline?.match(/@\s*([A-Za-z0-9][A-Za-z0-9 .&-]*)\s*$/)?.[1]?.trim() ?? null;

export const lumaEvent: Handler = async (payload, ctx) => {
  const url = String(payload.url);
  await ctx.emit('luma', `Opening ${url.replace('https://', '')} on Luma`, url);
  const page = await fetchPage(url);
  const e = parseLumaEvent(page.html, url);
  await ctx.emit('luma', `Reading ${e.name} on Luma`, e.url);
  const nodes: NodeRef[] = [];

  // If a host's public bio says "<role> @ <Org>" and Org is named in the event title, the venue is that company's place.
  const title = squash(e.name);
  const org = e.hosts.map((h) => orgOf(h.headline)).find((o) => o && title.includes(squash(o))) ?? null;

  let placeId: string | null = null;
  if (e.lat != null && e.lng != null && (e.venueName || org)) {
    const place = org
      ? await upsertPlace({ name: org, kind: 'company', address: e.address, lat: e.lat, lng: e.lng, photoUrl: null, externalId: `company:${squash(org)}` }, [org, `${org} HQ`, `${org}HQ`])
      : await upsertPlace({ name: e.venueName!, kind: 'venue', address: e.address, lat: e.lat, lng: e.lng, photoUrl: null, externalId: e.placeExternalId });
    placeId = place.id;
    nodes.push({ kind: 'place', id: place.id });
  }
  const ev = await upsertEvent({
    name: e.name, kind: /hack/i.test(e.name) ? 'hackathon' : 'meetup', url: e.url, startsAt: e.startsAt, endsAt: e.endsAt, lat: e.lat, lng: e.lng, placeId,
  });
  nodes.push({ kind: 'event', id: ev.id });
  if (e.guestCount) await sql()`update events set attendee_count = greatest(coalesce(attendee_count, 0), ${e.guestCount}) where id = ${ev.id}`;

  const link = async (list: typeof e.hosts, kind: 'hosted' | 'attended', verb: string) => {
    for (const h of list) {
      const hostOrg = kind === 'hosted' && placeId && org && orgOf(h.headline)?.toLowerCase() === org.toLowerCase();
      const p = await upsertPerson({
        name: h.name, lumaId: h.lumaId, photoUrl: h.photoUrl, headline: h.headline ?? null, x: h.x ?? null, instagram: h.instagram ?? null, site: h.site ?? null,
        publicRole: hostOrg ? h.headline : null, confidence: 0.9,
      }, e.url);
      nodes.push({ kind: 'person', id: p.id });
      await addEdge({ src: { kind: 'person', id: p.id }, dst: { kind: 'event', id: ev.id }, kind, evidence: `${verb} ${e.name}`, sourceUrl: e.url, confidence: 0.95 });
      if (hostOrg)
        await addEdge({ src: { kind: 'person', id: p.id }, dst: { kind: 'place', id: placeId! }, kind: 'role_at', evidence: `${h.headline} (host of ${e.name}, stated on their Luma profile)`, sourceUrl: e.url, confidence: 0.9 });
    }
  };
  await link(e.hosts, 'hosted', 'Hosted');
  await link(e.guests, 'attended', 'Attended');

  const next: JobSpec[] = [];
  const sub = DEVPOST_FOR_LUMA[url.replace(/^https?:\/\/[^/]+\//, '').split(/[/?#]/)[0]];
  if (sub) next.push({ kind: 'devpost_hackathon', key: sub, payload: { subdomain: sub, full: true } });
  return { nodes, next, summary: `${e.name}: found ${e.hosts.length} ${e.hosts.length === 1 ? 'host' : 'hosts'}${e.guests.length ? ` and ${e.guests.length} ${e.guests.length === 1 ? 'guest' : 'guests'}` : ''}${e.lat != null ? ', placed on the map' : ''}`, url: e.url };
};
