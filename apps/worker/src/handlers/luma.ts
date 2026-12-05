import { addEdge, fetchPage, parseLumaEvent, upsertEvent, upsertPerson, upsertPlace, type Handler, type NodeRef } from '@rooms/core';

export const lumaEvent: Handler = async (payload, ctx) => {
  const url = String(payload.url);
  await ctx.emit('luma', `Reading Luma event ${url.replace('https://', '')}`, url);
  const page = await fetchPage(url);
  const e = parseLumaEvent(page.html, url);
  const nodes: NodeRef[] = [];

  let placeId: string | null = null;
  if (e.lat != null && e.lng != null && e.venueName) {
    const place = await upsertPlace({ name: e.venueName, kind: 'venue', address: e.address, lat: e.lat, lng: e.lng, photoUrl: null, externalId: e.placeExternalId });
    placeId = place.id;
    nodes.push({ kind: 'place', id: place.id });
  }
  const ev = await upsertEvent({
    name: e.name, kind: /hack/i.test(e.name) ? 'hackathon' : 'meetup', url: e.url, startsAt: e.startsAt, endsAt: e.endsAt, lat: e.lat, lng: e.lng, placeId,
  });
  nodes.push({ kind: 'event', id: ev.id });

  const link = async (list: typeof e.hosts, kind: 'hosted' | 'attended', verb: string) => {
    for (const h of list) {
      const p = await upsertPerson({ name: h.name, lumaId: h.lumaId, photoUrl: h.photoUrl, headline: h.headline ?? null, x: h.x ?? null, instagram: h.instagram ?? null, site: h.site ?? null, confidence: 0.9 }, e.url);
      nodes.push({ kind: 'person', id: p.id });
      await addEdge({ src: { kind: 'person', id: p.id }, dst: { kind: 'event', id: ev.id }, kind, evidence: `${verb} ${e.name}`, sourceUrl: e.url, confidence: 0.95 });
    }
  };
  await link(e.hosts, 'hosted', 'Hosted');
  // A host whose public bio says "<role> @ <Org>" where Org is named in the event title holds that role at the venue.
  if (placeId) {
    const title = e.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const h of e.hosts) {
      const org = h.headline?.match(/@\s*([A-Za-z0-9][A-Za-z0-9 .&-]*)\s*$/)?.[1]?.trim();
      if (!org || !title.includes(org.toLowerCase().replace(/[^a-z0-9]/g, ''))) continue;
      const p = await upsertPerson({ name: h.name, lumaId: h.lumaId, publicRole: h.headline, confidence: 0.9 }, e.url);
      await addEdge({ src: { kind: 'person', id: p.id }, dst: { kind: 'place', id: placeId }, kind: 'role_at', evidence: `${h.headline} (host of ${e.name}, stated on their Luma profile)`, sourceUrl: e.url, confidence: 0.9 });
    }
  }
  await link(e.guests, 'attended', 'Attended');
  return { nodes, next: [], summary: `${e.name}: ${e.hosts.length} hosts, ${e.guests.length} guests${e.lat != null ? ', located' : ''}`, url: e.url };
};
