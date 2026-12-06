import { isAllDay } from './cityq';
import { sql } from './sql';
import { mergePerson, strongKeys, tidyName } from './identity';
import { TIE_KINDS, visible } from './graph';
import type { Edge, Event, Graph, Person, Place } from './types';

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Headlines are plain prose or null: no emoji lists, brackets or bare symbols. */
export function cleanHeadline(h: string | null | undefined): string | null {
  if (!h) return null;
  const t = h.trim();
  if (/^[\[{(]/.test(t) || !/\p{L}{3,}/u.test(t)) return null;
  return t;
}
export const personOf = (r: R): Person => ({
  id: r.id, name: r.name, photoUrl: r.photo_url, headline: cleanHeadline(r.headline), devpost: r.devpost, github: r.github,
  lumaId: r.luma_id, x: r.x, instagram: r.instagram, email: r.email, site: r.site, publicRole: r.public_role,
  confidence: r.confidence, hidden: r.hidden,
  ...(r.company ? { company: r.company } : {}), ...(r.job_title ? { jobTitle: r.job_title } : {}), ...(r.school ? { school: r.school } : {}),
  ...(r.location ? { location: r.location } : {}), ...(r.job_title && r.company ? { role: `${r.job_title} at ${r.company}` } : {}),
  ...(() => { const l = linksOf(r); return l.length ? { links: l } : {}; })(),
});
const handleOf = (v: string | null | undefined) => (v ? v.replace(/^@/, '').replace(/^https?:\/\/(www\.)?[^/]+\//, '').replace(/\/.*$/, '') : null);
/** Profile links from the person's own fields, no extra query. */
function linksOf(r: R): NonNullable<Person['links']> {
  const out: NonNullable<Person['links']> = [];
  if (r.devpost) out.push({ platform: 'devpost', url: `https://devpost.com/${r.devpost}` });
  if (r.github) out.push({ platform: 'github', url: `https://github.com/${r.github}` });
  if (r.linkedin) out.push({ platform: 'linkedin', url: `https://www.linkedin.com/in/${r.linkedin}/` });
  else if (typeof r.linkedin_url === 'string' && /^https?:\/\//.test(r.linkedin_url)) out.push({ platform: 'linkedin', url: r.linkedin_url });
  const x = handleOf(r.x), ig = handleOf(r.instagram);
  if (x) out.push({ platform: 'x', url: `https://x.com/${x}` });
  if (ig) out.push({ platform: 'instagram', url: `https://www.instagram.com/${ig}/` });
  if (r.site && /^https?:\/\//.test(r.site)) out.push({ platform: 'site', url: r.site });
  return out;
}
export const eventOf = (r: R): Event => ({
  id: r.id, name: r.name, kind: r.kind, url: r.url, startsAt: r.starts_at ? new Date(r.starts_at).toISOString() : null,
  endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null, lat: r.lat, lng: r.lng, placeId: r.place_id,
  ...(r.starts_at && isAllDay(new Date(r.starts_at).toISOString(), r.ends_at ? new Date(r.ends_at).toISOString() : null) ? { allDay: true } : {}),
  ...(r.post_count ? { postCount: Number(r.post_count) } : {}),
  ...(r.cover_url ? { coverUrl: String(r.cover_url) } : {}),
  ...(r.attendee_count ? { attendeeCount: Number(r.attendee_count) } : {}),
});
const ABBR: Record<string, string> = { east: 'e', west: 'w', north: 'n', south: 's', street: 'st', avenue: 'ave', road: 'rd', boulevard: 'blvd', drive: 'dr' };
const addrKey = (s: string) => s.toLowerCase().replace(/[.,]/g, '').split(/\s+/).map((w) => ABBR[w] ?? w).join(' ');
/** Drops repeated address parts ("100 Queens Quay East, 100 Queens Quay E, Toronto" -> "100 Queens Quay East, Toronto"). */
export function tidyAddress(a: string | null): string | null {
  if (!a) return a;
  const seen = new Set<string>();
  return a.split(',').map((p) => p.trim()).filter((p) => p && (seen.has(addrKey(p)) ? false : (seen.add(addrKey(p)), true))).join(', ');
}
export const placeOf = (r: R): Place => ({
  id: r.id, name: r.name, kind: r.kind, address: tidyAddress(r.address), lat: r.lat, lng: r.lng, photoUrl: r.photo_url, externalId: r.external_id,
});
export const edgeOf = (r: R): Edge => ({
  id: r.id, src: { kind: r.src_kind, id: r.src_id }, dst: { kind: r.dst_kind, id: r.dst_id }, kind: r.kind,
  evidence: r.evidence, sourceUrl: r.source_url, confidence: r.confidence, confirmed: r.confirmed,
});

/**
 * Evidence text that is true today. An event that has not ended is not "attended": the owner's Luma registration reads "You're registered"
 * (or "On now · you're registered" while it runs), other people's public guest entries read "Registered for X". Past events and here-now edges are left as stored.
 */
export function liveEvidence(e: Edge, ev: Event | undefined, meId: string, now = Date.now()): Edge {
  if (e.kind !== 'attended' || e.dst.kind !== 'event' || !ev?.startsAt || e.evidence === HERE_NOW) return e;
  const start = Date.parse(ev.startsAt);
  const end = ev.endsAt ? Date.parse(ev.endsAt) : start + (ev.allDay ? 24 : ev.kind === 'hackathon' ? 48 : 4) * 3600_000;
  if (now > end) return e;
  const on = now >= start;
  if (e.src.id === meId && (e.evidence.startsWith(LUMA_GOING) || e.evidence === 'You added this event' || /^Attended /.test(e.evidence))) return { ...e, evidence: on ? "On now · you're registered" : "You're registered" };
  if (/^Attended /.test(e.evidence)) return { ...e, evidence: `Registered for ${ev.name}` };
  return e;
}

const isUnique = (e: unknown) => (e as { code?: string })?.code === '23505';

async function findByKeys(p: Partial<Person>): Promise<Person | null> {
  const db = sql();
  const rows = await db`select * from people where
    (${p.devpost ?? null}::text is not null and lower(devpost) = lower(${p.devpost ?? null}::text))
    or (${p.github ?? null}::text is not null and lower(github) = lower(${p.github ?? null}::text))
    or (${p.lumaId ?? null}::text is not null and luma_id = ${p.lumaId ?? null}::text)
    order by created_at limit 1`;
  return rows[0] ? personOf(rows[0]) : null;
}

async function findOnPage(name: string, sourceUrl: string): Promise<Person | null> {
  const [r] = await sql()`select * from people where lower(name) = lower(${name}) and source_url = ${sourceUrl}
    and devpost is null and github is null and luma_id is null limit 1`;
  return r ? personOf(r) : null;
}

/** Finds by strong key and merges, or creates. A bare name always creates a new, low-confidence person. */
export async function upsertPerson(incoming: Partial<Person> & { name: string }, sourceUrl: string): Promise<Person> {
  incoming = { ...incoming, name: tidyName(incoming.name, incoming.devpost), headline: incoming.headline === undefined ? undefined : cleanHeadline(incoming.headline) };
  const db = sql();
  const keyed = strongKeys(incoming).length > 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    // Without a strong key, only the same name from the same page counts as the same person.
    const existing = keyed ? await findByKeys(incoming) : await findOnPage(incoming.name, sourceUrl);
    if (existing) {
      const m = mergePerson(existing, incoming);
      // A photo the person chose (photo_pinned) is never replaced by what a page shows.
      const write = async (mm: Person) => db`update people set name = ${mm.name}, photo_url = case when photo_pinned then photo_url else ${mm.photoUrl} end, headline = ${mm.headline},
        devpost = ${mm.devpost}, github = ${mm.github}, luma_id = ${mm.lumaId}, x = ${mm.x}, instagram = ${mm.instagram},
        email = ${mm.email}, site = ${mm.site}, public_role = ${mm.publicRole}, confidence = ${mm.confidence}, hidden = ${mm.hidden}
        where id = ${existing.id}`;
      try { await write(m); } catch (e) {
        if (!isUnique(e)) throw e;
        // A strong key already belongs to another row: keep ours, drop the colliding key.
        await write({ ...m, devpost: existing.devpost, github: existing.github, lumaId: existing.lumaId });
        return { ...m, devpost: existing.devpost, github: existing.github, lumaId: existing.lumaId, id: existing.id };
      }
      return { ...m, id: existing.id };
    }
    const m = mergePerson(null, { ...incoming, confidence: incoming.confidence ?? (keyed ? 0.9 : 0.5) });
    try {
      const [r] = await db`insert into people (name, photo_url, headline, devpost, github, luma_id, x, instagram, email, site, public_role, confidence, hidden, source_url)
        values (${m.name}, ${m.photoUrl}, ${m.headline}, ${m.devpost}, ${m.github}, ${m.lumaId}, ${m.x}, ${m.instagram}, ${m.email}, ${m.site}, ${m.publicRole}, ${m.confidence}, ${m.hidden}, ${sourceUrl})
        returning *`;
      return personOf(r);
    } catch (e) {
      if (!isUnique(e)) throw e; // lost a race: loop once and merge instead
    }
  }
  throw new Error(`upsertPerson: could not upsert ${incoming.name}`);
}

/**
 * The same real event often has a Luma page and a Devpost page. When a new url has a start time and a location, an existing event
 * starting within 36 hours and sitting within about 1 km with the same first six letters of name is the same event (geocoded addresses are only roughly placed): it gets the new facts instead of a second row.
 */
/** One spelling per event page: lower-case host, no query or fragment, no trailing slash. */
export function normEventUrl(raw: string): string {
  try { const u = new URL(raw.trim()); u.hash = ''; u.search = ''; u.hostname = u.hostname.toLowerCase(); return u.toString().replace(/\/+$/, ''); } catch { return raw.trim().replace(/\/+$/, ''); }
}

export async function upsertEvent(e: Omit<Event, 'id'>): Promise<Event> {
  e = { ...e, url: normEventUrl(e.url) };
  const db = sql();
  if (e.startsAt) {
    const [same] = await db`select * from events where url <> ${e.url}
      and not exists (select 1 from events x where x.url = ${e.url})
      and starts_at between ${e.startsAt}::timestamptz - interval '36 hours' and ${e.startsAt}::timestamptz + interval '36 hours'
      and (lat is null or ${e.lat}::float8 is null or (abs(lat - ${e.lat}::float8) < 0.01 and abs(lng - ${e.lng}::float8) < 0.014))
      and left(regexp_replace(lower(name), '[^a-z0-9]', '', 'g'), 6) = left(regexp_replace(lower(${e.name}), '[^a-z0-9]', '', 'g'), 6) order by created_at limit 1`;
    if (same) {
      const [r] = await db`update events set ends_at = coalesce(ends_at, ${e.endsAt}), place_id = coalesce(${e.placeId}::uuid, place_id),
        lat = coalesce(lat, ${e.lat}::float8), lng = coalesce(lng, ${e.lng}::float8) where id = ${same.id} returning *`;
      return eventOf(r);
    }
  }
  const [r] = await sql()`insert into events (name, kind, url, starts_at, ends_at, lat, lng, place_id)
    values (${e.name}, ${e.kind}, ${e.url}, ${e.startsAt}, ${e.endsAt}, ${e.lat}, ${e.lng}, ${e.placeId})
    on conflict (url) do update set
      name = excluded.name,
      kind = case when events.kind = 'other' then excluded.kind else events.kind end,
      starts_at = coalesce(events.starts_at, excluded.starts_at),
      ends_at = coalesce(events.ends_at, excluded.ends_at),
      lat = coalesce(excluded.lat, events.lat),
      lng = coalesce(excluded.lng, events.lng),
      place_id = coalesce(excluded.place_id, events.place_id)
    returning *`;
  return eventOf(r);
}

export async function upsertPlace(p: Omit<Place, 'id'>, aliases: string[] = []): Promise<Place> {
  const db = sql();
  if (p.externalId) {
    const [r] = await db`insert into places (name, kind, address, lat, lng, photo_url, external_id, aliases)
      values (${p.name}, ${p.kind}, ${p.address}, ${p.lat}, ${p.lng}, ${p.photoUrl}, ${p.externalId}, ${aliases})
      on conflict (external_id) do update set address = coalesce(places.address, excluded.address), photo_url = coalesce(places.photo_url, excluded.photo_url),
        aliases = (select array(select distinct unnest(places.aliases || excluded.aliases)))
      returning *`;
    return placeOf(r);
  }
  const [hit] = await db`select * from places where lower(name) = lower(${p.name})
    and round(lat::numeric, 3) = round(${p.lat}::numeric, 3) and round(lng::numeric, 3) = round(${p.lng}::numeric, 3) limit 1`;
  if (hit) return placeOf(hit);
  const [r] = await db`insert into places (name, kind, address, lat, lng, photo_url) values (${p.name}, ${p.kind}, ${p.address}, ${p.lat}, ${p.lng}, ${p.photoUrl}) returning *`;
  return placeOf(r);
}

export async function addEdge(e: Omit<Edge, 'id' | 'confirmed'>): Promise<void> {
  let { src, dst } = e;
  // A teammate link is symmetric: store it once, smaller id first.
  if (e.kind === 'teammate' && src.id > dst.id) [src, dst] = [dst, src];
  if (src.kind === dst.kind && src.id === dst.id) return;
  await sql()`insert into edges (src_kind, src_id, dst_kind, dst_id, kind, evidence, source_url, confidence)
    values (${src.kind}, ${src.id}, ${dst.kind}, ${dst.id}, ${e.kind}, ${e.evidence}, ${e.sourceUrl}, ${e.confidence})
    on conflict (src_kind, src_id, dst_kind, dst_id, kind, source_url) do nothing`;
}

export const HERE_NOW = "You're here now";
/** Evidence prefix for events a person is registered for on Luma (written by scripts/attended.mts); new sessions for them re-read these events. */
export const LUMA_GOING = 'Registered on Luma';

async function mergeMaps() {
  const db = sql();
  const ev = new Map<string, string>(), pl = new Map<string, string>();
  const [er, pr] = await Promise.all([db`select id, merged_into from events where merged_into is not null`, db`select id, merged_into from places where merged_into is not null`]);
  for (const r of er) ev.set(r.id, r.merged_into);
  for (const r of pr) pl.set(r.id, r.merged_into);
  const follow = (m: Map<string, string>, id: string) => { let c = id; for (let i = 0; i < 6 && m.has(c); i++) c = m.get(c)!; return c; };
  return { ev, pl, event: (id: string) => follow(ev, id), place: (id: string) => follow(pl, id) };
}

/** Soft merge: the loser keeps its row but every read resolves to the winner. */
export async function mergeEvents(loserId: string, winnerId: string) {
  if (loserId === winnerId) return;
  const db = sql();
  await db`update events w set ends_at = coalesce(w.ends_at, l.ends_at), starts_at = coalesce(w.starts_at, l.starts_at), place_id = coalesce(w.place_id, l.place_id)
    from events l where w.id = ${winnerId} and l.id = ${loserId}`;
  await db`update events set merged_into = ${winnerId} where id = ${loserId}`;
}
export async function mergePlaces(loserId: string, winnerId: string) {
  if (loserId === winnerId) return;
  await sql()`update places set merged_into = ${winnerId} where id = ${loserId}`;
}

/** Soft-hide: the place stays in the table but never reaches a graph or a search. */
export async function hidePlace(id: string) {
  await sql()`update places set hidden = true where id = ${id}`;
}

/** Sets or clears an event's map location (used when a location could not be placed precisely). */
export async function setEventLocation(id: string, lat: number | null, lng: number | null, placeId: string | null) {
  await sql()`update events set lat = ${lat}, lng = ${lng}, place_id = ${placeId} where id = ${id}`;
}

const graphCache = new Map<string, { at: number; p: Promise<Graph> }>();
const GRAPH_TTL_MS = 3000;
/** Drops the short-lived graph cache (after a local change such as hiding someone). */
export const forgetGraphs = () => graphCache.clear();

/**
 * The session's graph: everything in session_items, plus the session owner, the places of its events, edges among them, and
 * anyone who has said "You're here now" at one of its events (only people who picked a real Devpost or GitHub profile).
 * Merged events and places resolve to the surviving row. Already visible(). Cached for a few seconds per session.
 */
const refreshing = new Set<string>();
/**
 * `maxAgeMs`: a caller that can use an older copy (a draft, written from facts that rarely change) gets
 * the cached graph up to that age at once, and a refresh starts in the background when it is past the TTL.
 */
export function loadGraph(sessionId: string, opts: { fresh?: boolean; maxAgeMs?: number } = {}): Promise<Graph> {
  const hit = graphCache.get(sessionId);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (!opts.fresh && hit && age < GRAPH_TTL_MS) return hit.p;
  if (!opts.fresh && hit && opts.maxAgeMs && age < opts.maxAgeMs) {
    if (!refreshing.has(sessionId)) {
      refreshing.add(sessionId);
      const next = loadGraphNow(sessionId);
      next.then(() => graphCache.set(sessionId, { at: Date.now(), p: next }), () => {}).finally(() => refreshing.delete(sessionId));
    }
    return hit.p;
  }
  const p = loadGraphNow(sessionId);
  graphCache.set(sessionId, { at: Date.now(), p });
  p.catch(() => graphCache.delete(sessionId));
  if (graphCache.size > 200) for (const k of graphCache.keys()) { graphCache.delete(k); if (graphCache.size <= 100) break; }
  return p;
}

async function loadGraphNow(sessionId: string): Promise<Graph> {
  const db = sql();
  // Round trip 1: the session, its items, the merge maps and who is "here now" (all independent).
  const [sRows, items, m, here, passRows, tieRows] = await Promise.all([
    db`select person_id from sessions where id = ${sessionId}`,
    db`select kind, node_id from session_items where session_id = ${sessionId}`,
    mergeMaps(),
    db`select distinct e.src_id from edges e join people p on p.id = e.src_id
        join events ev on ev.id = e.dst_id
        where e.kind = 'attended' and e.evidence = ${HERE_NOW} and not e.hidden
          and ev.starts_at <= now() and coalesce(ev.ends_at, ev.starts_at + (case when ev.kind = 'hackathon' then interval '48 hours' else interval '4 hours' end)) + interval '6 hours' >= now()
          and (p.devpost is not null or p.github is not null or p.id = (select person_id from sessions where id = ${sessionId}))
          and (e.dst_id in (select node_id from session_items where session_id = ${sessionId} and kind = 'event')
            or e.dst_id in (select id from events where merged_into in (select node_id from session_items where session_id = ${sessionId} and kind = 'event')))`,
    // Real StreetPass encounters of the owner (never sample ones: those only appear inside StreetPass answers).
    // They belong to this visitor (the account, else the session), not to the public person picked: see streetpass.ts ownerOf.
    db`with v as (select coalesce((select 'a:' || a.account_id from account_sessions a where a.session_id = ${sessionId} order by a.created_at desc limit 1), 's:' || ${sessionId}::text) as k)
        select case when x.a_visitor = v.k then x.b_person else x.a_person end as other, x.event_id, x.first_at, x.last_at, x.seconds, x.count,
          ev.name as event_name, pl.name as place_name
        from v join streetpass_encounters x on (x.a_visitor = v.k or x.b_visitor = v.k) and not x.demo
        left join events ev on ev.id = x.event_id left join places pl on pl.id = coalesce(x.place_id, ev.place_id)
        order by x.last_at desc limit 200`.catch(() => [] as R[]),
    // The owner's direct public ties (GitHub collaborators and mutual follows, LinkedIn post mentions...): stored once per
    // profile, so a later session would otherwise not list them in session_items.
    db`select distinct case when e.src_id = s.person_id then e.dst_id else e.src_id end as other
        from sessions s join edges e on (e.src_id = s.person_id or e.dst_id = s.person_id)
        where s.id = ${sessionId} and e.src_kind = 'person' and e.dst_kind = 'person' and not e.hidden
          and e.kind = any(${[...TIE_KINDS]}::text[]) and e.confidence >= 0.6
        limit 60`.catch(() => [] as R[]),
  ]);
  const s = sRows[0];
  if (!s) throw new Error('unknown session');
  const ids = (k: string) => items.filter((i) => i.kind === k).map((i) => i.node_id as string);
  const eventIds = [...new Set(ids('event').map(m.event))];
  const evWithLosers = [...new Set([...eventIds, ...[...m.ev.keys()].filter((k) => eventIds.includes(m.event(k)))])];
  const personIds = [...new Set([...ids('person'), ...here.map((r) => r.src_id as string), ...passRows.map((r) => r.other as string), ...tieRows.map((r) => r.other as string), ...(s.person_id ? [s.person_id as string] : [])])];
  const placeItems = [...new Set(ids('place').map(m.place))];
  const none = ['00000000-0000-0000-0000-000000000000'];
  const A = [...personIds, ...evWithLosers];
  // Round trip 2: people, events, places and edges in parallel, one query per table.
  const [people, events, places, rows] = await Promise.all([
    // a LinkedIn profile held only in person_links (people.linkedin unset) still reaches the person's links
    db`select p.*, (select l.url from person_links l where l.person_id = p.id and l.platform = 'linkedin' and l.url ~* 'linkedin\\.com/in/' limit 1) as linkedin_url
        from people p where p.id = any(${personIds.length ? personIds : none}::uuid[])`,
    db`select * from events where id = any(${eventIds.length ? eventIds : none}::uuid[])`,
    db`select * from places where not hidden and merged_into is null and (id = any(${placeItems.length ? placeItems : none}::uuid[])
        or id in (select coalesce(pl.merged_into, pl.id) from places pl where pl.id in (select place_id from events where id = any(${eventIds.length ? eventIds : none}::uuid[]))))`,
    db`select * from edges where not hidden and ((src_id = any(${A.length ? A : none}::uuid[]) and (dst_id = any(${A.length ? A : none}::uuid[]) or dst_kind = 'place'))
        or (dst_id = any(${A.length ? A : none}::uuid[]) and src_kind = 'place'))`,
  ]);
  const shown = new Set(places.map((r) => r.id as string));
  const ok = new Set<string>([...personIds, ...evWithLosers, ...shown, ...[...m.pl.keys()].filter((k) => shown.has(m.place(k)))]);
  const fix = (r: { kind: string; id: string }) => ({ kind: r.kind, id: r.kind === 'event' ? m.event(r.id) : r.kind === 'place' ? m.place(r.id) : r.id });
  const seen = new Map<string, Edge>();
  for (const r of rows) {
    if (!ok.has(r.src_id) || !ok.has(r.dst_id)) continue;
    const e = edgeOf(r);
    e.src = fix(e.src) as Edge['src'];
    e.dst = fix(e.dst) as Edge['dst'];
    const k = `${e.src.id}|${e.dst.id}|${e.kind}`;
    const prev = seen.get(k);
    if (!prev || (e.confirmed && !prev.confirmed) || (e.evidence === HERE_NOW && prev.evidence !== HERE_NOW && !prev.confirmed)) seen.set(k, e);
  }
  const g: Graph = {
    meId: (s.person_id as string | null) ?? '',
    people: Object.fromEntries(people.map((r) => [r.id, personOf(r)])),
    events: Object.fromEntries(events.map((r) => [r.id, { ...eventOf(r), placeId: r.place_id && shown.has(m.place(r.place_id)) ? m.place(r.place_id) : null }])),
    places: Object.fromEntries(places.map((r) => [r.id, placeOf(r)])),
    edges: [...seen.values()],
    ...(passRows.length ? { streetpass: passRows.map((r) => ({
      personId: r.other as string, eventId: (r.event_id as string | null) ?? null, eventName: (r.event_name as string | null) ?? null, placeName: (r.place_name as string | null) ?? null,
      firstAt: new Date(r.first_at).toISOString(), lastAt: new Date(r.last_at).toISOString(), minutes: Math.round((Number(r.seconds) / 60) * 10) / 10, count: Number(r.count), demo: false,
    })) } : {}),
  };
  g.edges = g.edges.map((e) => liveEvidence(e, g.events[e.dst.id], g.meId));
  return visible(g);
}

/** Puts a person back (QA clean-up). */
export async function unhidePerson(id: string) { await sql()`update people set hidden = false where id = ${id}`; forgetGraphs(); }
/** Clears the confirmed flag on every edge between two people (QA clean-up). */
export async function unconfirmBetween(a: string, b: string) { await sql()`update edges set confirmed = false where (src_id = ${a} and dst_id = ${b}) or (src_id = ${b} and dst_id = ${a})`; forgetGraphs(); }

/** Project titles and hackathons a person has public edges for (Devpost "Submitted X to Y"), used to say why someone fits. */
export async function projectsOf(personIds: string[]): Promise<Record<string, { projects: string[]; hackathons: number }>> {
  if (!personIds.length) return {};
  const rows = await sql()`select src_id, evidence from edges where kind = 'attended' and src_id = any(${personIds}::uuid[]) and evidence like 'Submitted "%'`;
  const out: Record<string, { projects: string[]; hackathons: number }> = {};
  for (const r of rows) {
    const o = (out[r.src_id] ??= { projects: [], hackathons: 0 });
    o.hackathons++;
    const m = /^Submitted "(.+)" to /.exec(r.evidence as string);
    if (m && !o.projects.includes(m[1]) && o.projects.length < 6) o.projects.push(m[1]);
  }
  return out;
}

/** Hides every "You're here now" edge except those of the listed Devpost usernames (test and QA sessions leave none behind). */
export async function hideHereNowExcept(keepDevposts: string[]): Promise<number> {
  const rows = await sql()`update edges set hidden = true where evidence = ${HERE_NOW} and not hidden
    and src_id not in (select id from people where lower(devpost) = any(${keepDevposts.map((d) => d.toLowerCase())}::text[])) returning id`;
  forgetGraphs();
  return rows.length;
}

/** An existing person with this name whose stated public role or headline equals the given title (same person, different page). */
export async function findPersonByNameRole(name: string, title: string | null): Promise<Person | null> {
  if (!title) return null;
  const rows = await sql()`select * from people where lower(name) = lower(${name}) and not hidden
    and (lower(public_role) = lower(${title}) or lower(headline) = lower(${title})) limit 2`;
  return rows.length === 1 ? personOf(rows[0]) : null;
}

/** Display-name fix for an existing row (used by scripts/fix-names.mts). */
export async function renamePerson(id: string, name: string) { await sql()`update people set name = ${name} where id = ${id}`; }
