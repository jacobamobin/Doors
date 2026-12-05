import { z } from 'zod';
import { sql } from './sql';
import { extract } from './llm';
import { normalizePostUrl } from './posts';
import type { EventPost } from './blocks';
import { upsertPlace, upsertPerson, addEdge } from './db';
import type { CityHost, LumaListing } from './city';

export interface CityEvent {
  /** Cover image from the Luma listing, when it gave one. */
  coverUrl?: string | null;
  id: string; name: string; startsAt: string | null; endsAt: string | null; lat: number | null; lng: number | null; placeName: string | null; url: string;
  source: 'luma' | 'devpost'; hosts: { name: string; url: string | null }[]; attendeeCount: number | null; tags: string[]; postCount: number; mine: boolean;
}

/** Stores one public listing as a plain event row marked city = true. No session is touched and no job is queued. */
export async function upsertCityEvent(l: LumaListing & { tags: string[]; kind: string; source?: 'luma' | 'devpost' }, placeCache: Map<string, string>): Promise<string> {
  const db = sql();
  let placeId: string | null = null;
  if (l.lat != null && l.lng != null && (l.venueName || l.address)) {
    const key = l.placeExternalId ?? `${l.venueName}|${l.lat.toFixed(4)}|${l.lng.toFixed(4)}`;
    placeId = placeCache.get(key) ?? null;
    if (!placeId) {
      const p = await upsertPlace({ name: l.venueName ?? l.address!, kind: 'venue', address: l.address, lat: l.lat, lng: l.lng, photoUrl: null, externalId: l.placeExternalId });
      placeId = p.id; placeCache.set(key, p.id);
    }
  }
  const hosts = l.hosts.map((h) => ({ name: h.name, url: h.url }));
  const [r] = await db`insert into events (name, kind, url, starts_at, ends_at, lat, lng, place_id, city, tags, attendee_count, hosts, source, place_name, calendar_id, cover_url)
    values (${l.name}, ${l.kind}, ${l.url}, ${l.startsAt}, ${l.endsAt}, ${l.lat}, ${l.lng}, ${placeId}, true, ${l.tags}, ${l.attendeeCount}, ${db.json(hosts as never)}, ${l.source ?? 'luma'}, ${l.venueName}, ${l.calendarId}, ${l.coverUrl ?? null})
    on conflict (url) do update set
      city = true, tags = excluded.tags, attendee_count = coalesce(excluded.attendee_count, events.attendee_count),
      hosts = case when jsonb_array_length(excluded.hosts) > 0 then excluded.hosts else events.hosts end,
      source = coalesce(events.source, excluded.source), place_name = coalesce(excluded.place_name, events.place_name), calendar_id = coalesce(excluded.calendar_id, events.calendar_id), cover_url = coalesce(excluded.cover_url, events.cover_url),
      starts_at = coalesce(excluded.starts_at, events.starts_at), ends_at = coalesce(excluded.ends_at, events.ends_at),
      lat = coalesce(events.lat, excluded.lat), lng = coalesce(events.lng, excluded.lng), place_id = coalesce(events.place_id, excluded.place_id)
    returning id`;
  return r.id as string;
}

/** Public hosts (and featured guests when the page shows them) become people with a hosted/attended edge. */
export async function linkPublicPeople(eventId: string, l: Pick<LumaListing, 'name' | 'url' | 'hosts' | 'featuredGuests'>, personCache: Map<string, string>) {
  const one = async (h: CityHost, kind: 'hosted' | 'attended', verb: string) => {
    const key = h.lumaId ?? h.name;
    let id = personCache.get(key);
    if (!id) {
      const p = await upsertPerson({ name: h.name, lumaId: h.lumaId ?? undefined, photoUrl: h.photoUrl, headline: h.headline, x: h.x, instagram: h.instagram, confidence: 0.9 }, l.url);
      id = p.id; personCache.set(key, id);
    }
    await addEdge({ src: { kind: 'person', id }, dst: { kind: 'event', id: eventId }, kind, evidence: `${verb} ${l.name}`, sourceUrl: l.url, confidence: 0.95 });
  };
  for (const h of l.hosts) await one(h, 'hosted', 'Hosted');
  for (const g of l.featuredGuests) await one(g, 'attended', 'Attended');
}

type Row = { id: string; name: string; starts_at: Date | null; ends_at: Date | null; lat: number | null; lng: number | null; place_name: string | null; url: string; source: string | null; hosts: { name: string; url: string | null }[]; attendee_count: number | null; tags: string[]; post_count: number; cover_url: string | null };
let cache: { at: number; rows: Row[] } | null = null;
let loading: Promise<Row[]> | null = null;
async function allCity(): Promise<Row[]> {
  const load = () => (loading ??= sql()<Row[]>`select id, name, starts_at, ends_at, lat, lng, place_name, url, source, hosts, attendee_count, tags, post_count, cover_url from events
    where city and not city_hidden and merged_into is null and starts_at is not null order by starts_at`
    .then((rows) => { cache = { at: Date.now(), rows }; return rows; }).finally(() => { loading = null; }));
  if (!cache) return load();
  if (Date.now() - cache.at > 60_000) void load().catch(() => undefined); // stale-while-revalidate: answer now, refresh behind
  return cache.rows;
}

/** City events in a window from an in-memory copy (refreshed at most every 60 s). `mine` marks the ones already in the given session's graph. */
export async function listCityEvents(o: { from?: string; to?: string; q?: string; sessionId?: string }): Promise<CityEvent[]> {
  const from = o.from && !Number.isNaN(Date.parse(o.from)) ? Date.parse(o.from) : -Infinity;
  const to = o.to && !Number.isNaN(Date.parse(o.to)) ? Date.parse(o.to) : Infinity;
  const q = (o.q ?? '').trim().slice(0, 80).toLowerCase();
  const rows = (await allCity()).filter((r) => {
    const t = new Date(r.starts_at!).getTime();
    return t >= from && t <= to && (!q || r.name.toLowerCase().includes(q) || (r.place_name ?? '').toLowerCase().includes(q) || (r.hosts ?? []).some((h) => h.name.toLowerCase().includes(q)));
  }).slice(0, 1500);
  let mine = new Set<string>();
  if (o.sessionId) {
    const m = await sql()<{ id: string }[]>`select coalesce(e.merged_into, e.id) as id from session_items i join events e on e.id = i.node_id where i.session_id = ${o.sessionId} and i.kind = 'event'`;
    mine = new Set(m.map((x) => x.id));
  }
  return rows.map((r) => ({
    id: r.id, name: r.name, startsAt: r.starts_at ? new Date(r.starts_at).toISOString() : null, endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null,
    lat: r.lat, lng: r.lng, placeName: r.place_name, url: r.url, source: (r.source === 'devpost' ? 'devpost' : 'luma') as 'luma' | 'devpost',
    hosts: r.hosts ?? [], attendeeCount: r.attendee_count, tags: r.tags ?? [], postCount: r.post_count ?? 0, coverUrl: r.cover_url ?? null, mine: mine.has(r.id),
  }));
}

/** Qwen's yes/no on whether each numbered event line is technology-related. Only used for events the cheap rule could not decide. */
export async function qwenTech(lines: string[]): Promise<boolean[]> {
  const out = await extract(z.object({ tech: z.array(z.boolean()) }), 'For each numbered Toronto event, answer true only if it is clearly technology-focused (software, AI, startups, hackathons, engineering, developer or founder community). Wellness, beauty, fitness, food, nightlife, dating, art and general networking are false unless the title has a clear tech term. Return {"tech": [one boolean per event, in order]}.', lines.map((l, n) => `${n}. ${l}`).join('\n'));
  return lines.map((_, n) => out.tech[n] === true);
}

/** Public posts about one event, newest first. */
export async function listPosts(eventId: string, limit = 30): Promise<EventPost[]> {
  const rows = await sql()<{ url: string; platform: string; author_handle: string | null; author_name: string | null; caption: string | null; posted_at: Date | null; kind: string; person_id: string | null }[]>`
    select url, platform, author_handle, author_name, caption, posted_at, kind, person_id from event_posts
    where not hidden and event_id in (select id from events where id = coalesce((select merged_into from events where id = ${eventId}), ${eventId}::uuid) or merged_into = coalesce((select merged_into from events where id = ${eventId}), ${eventId}::uuid))
    order by posted_at desc nulls last, created_at desc limit ${Math.min(limit, 30)}`;
  return rows.map((r) => ({
    url: r.url, embedUrl: normalizePostUrl(r.url)?.embedUrl ?? null, platform: r.platform as EventPost['platform'], author: r.author_name ?? r.author_handle,
    personId: r.person_id, caption: r.caption, postedAt: r.posted_at ? new Date(r.posted_at).toISOString() : null, kind: r.kind as EventPost['kind'],
  }));
}

/** An event by name words (city or not), newest first. */
export async function findEventsByWords(words: string[], limit = 3): Promise<{ id: string; name: string; url: string }[]> {
  if (!words.length) return [];
  return sql()<{ id: string; name: string; url: string }[]>`select id, name, url from events where merged_into is null and name ilike ${'%' + words.join('%') + '%'} order by starts_at desc nulls last limit ${limit}`;
}
