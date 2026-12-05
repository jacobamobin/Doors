import { z } from 'zod';
import { sql } from './sql';
import { extract } from './llm';
import { normalizePostUrl, dedupePosts } from './posts';
import type { EventPost } from './blocks';
import { upsertPlace, upsertPerson, addEdge, normEventUrl } from './db';
import { areaOf, isHackathon, type CityHost, type LumaListing } from './city';
import { isAllDay } from './cityq';

export interface CityEvent {
  /** Cover image from the Luma listing, when it gave one. */
  coverUrl?: string | null;
  id: string; name: string; startsAt: string | null; endsAt: string | null; lat: number | null; lng: number | null; placeName: string | null; url: string;
  source: 'luma' | 'devpost'; hosts: { name: string; url: string | null }[]; attendeeCount: number | null; tags: string[]; postCount: number; mine: boolean;
  /** The listing gave only a date. Show "all day", never 12:00 a.m. */
  allDay?: boolean;
  /** Null for Toronto and its suburbs, else "Waterloo region", "Hamilton" or "outside Toronto". Lists show it when it is set. */
  area?: string | null;
  /** True for a real hackathon (Devpost listing, or hack/hackathon/hacks in the title). */
  hackathon?: boolean;
  /** Submitted projects and named judges we hold for this event (hackathons from Devpost). */
  projectCount?: number;
  judgeCount?: number;
  /** Set when `mine`: "You're registered" (upcoming), "On now · you're registered", or "You were there" only once it has ended. */
  mineLabel?: string | null;
}

/** Stores one public listing as a plain event row marked city = true. No session is touched and no job is queued. */
export async function upsertCityEvent(l: LumaListing & { tags: string[]; kind: string; source?: 'luma' | 'devpost' }, placeCache: Map<string, string>): Promise<string> {
  const db = sql();
  l = { ...l, url: normEventUrl(l.url) };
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

type Row = { id: string; name: string; starts_at: Date | null; ends_at: Date | null; lat: number | null; lng: number | null; place_name: string | null; url: string; kind: string; source: string | null; hosts: { name: string; url: string | null }[]; attendee_count: number | null; tags: string[]; post_count: number; cover_url: string | null; project_count: number; judge_count: number };
let cache: { at: number; rows: Row[] } | null = null;
let loading: Promise<Row[]> | null = null;
async function allCity(): Promise<Row[]> {
  const load = () => (loading ??= sql()<Row[]>`select id, name, starts_at, ends_at, lat, lng, place_name, url, kind, source, hosts, attendee_count, tags, post_count, cover_url,
    (select count(*)::int from projects p where p.event_id = events.id) as project_count,
    (select count(distinct ed.src_id)::int from edges ed where ed.dst_id = events.id and ed.kind = 'role_at' and ed.evidence like 'Judge at %' and not ed.hidden) as judge_count from events
    where city and not city_hidden and merged_into is null and starts_at is not null order by starts_at`
    .then((rows) => { cache = { at: Date.now(), rows }; return rows; }).finally(() => { loading = null; }));
  if (!cache) return load();
  if (Date.now() - cache.at > 60_000) void load().catch(() => undefined); // stale-while-revalidate: answer now, refresh behind
  return cache.rows;
}

/** City events in a window from an in-memory copy (refreshed at most every 60 s). `mine` marks the ones already in the given session's graph. */
export async function listCityEvents(o: { from?: string; to?: string; q?: string; sessionId?: string; bbox?: string; category?: string; limit?: number }): Promise<CityEvent[]> {
  // bbox = west,south,east,north (events without coordinates are always kept); category = comma list of tags (any match).
  const bb = (o.bbox ?? '').split(',').map(Number);
  const box = bb.length === 4 && bb.every(Number.isFinite) ? { w: bb[0], s: bb[1], e: bb[2], n: bb[3] } : null;
  const cats = (o.category ?? '').toLowerCase().split(',').map((c) => c.trim()).filter(Boolean);
  const from = o.from && !Number.isNaN(Date.parse(o.from)) ? Date.parse(o.from) : -Infinity;
  const to = o.to && !Number.isNaN(Date.parse(o.to)) ? Date.parse(o.to) : Infinity;
  const q = (o.q ?? '').trim().slice(0, 80).toLowerCase();
  const rows = (await allCity()).filter((r) => {
    const t = new Date(r.starts_at!).getTime();
    // An event that is on right now still counts as coming up: it is listed until it ends (all-day and hackathon listings without an end run a day / two days).
    const st = new Date(r.starts_at!).toISOString(), en = r.ends_at ? new Date(r.ends_at).toISOString() : null;
    const end = en ? Date.parse(en) : t + (isAllDay(st, en) ? 24 : r.kind === 'hackathon' ? 48 : 4) * 3600_000;
    if (box && r.lat != null && r.lng != null && (r.lng < box.w || r.lng > box.e || r.lat < box.s || r.lat > box.n)) return false;
    if (cats.length && !cats.some((c) => (r.tags ?? []).includes(c) || (c === 'hackathon' && isHackathon(r.name, r.source)))) return false;
    return t <= to && (t >= from || end >= from) && (!q || r.name.toLowerCase().includes(q) || (r.place_name ?? '').toLowerCase().includes(q) || (r.hosts ?? []).some((h) => h.name.toLowerCase().includes(q)));
  }).slice(0, Math.min(Math.max(o.limit ?? 1500, 1), 1500));
  let mine = new Set<string>();
  if (o.sessionId) {
    const m = await sql()<{ id: string }[]>`select coalesce(e.merged_into, e.id) as id from session_items i join events e on e.id = i.node_id where i.session_id = ${o.sessionId} and i.kind = 'event'`;
    mine = new Set(m.map((x) => x.id));
  }
  const now = Date.now();
  return rows.map((r) => {
    const st = new Date(r.starts_at!).toISOString(), en = r.ends_at ? new Date(r.ends_at).toISOString() : null;
    const allDay = isAllDay(st, en);
    const end = en ? Date.parse(en) : Date.parse(st) + (allDay ? 24 : r.kind === 'hackathon' ? 48 : 4) * 3600_000;
    const isMine = mine.has(r.id);
    return {
    ...(allDay ? { allDay: true } : {}), area: areaOf(r.lat, r.lng), ...(r.project_count ? { projectCount: r.project_count } : {}), ...(r.judge_count ? { judgeCount: r.judge_count } : {}), hackathon: isHackathon(r.name, r.source), mineLabel: isMine ? (now > end ? 'You were there' : now >= Date.parse(st) ? "On now · you're registered" : "You're registered") : null,
    id: r.id, name: r.name, startsAt: r.starts_at ? new Date(r.starts_at).toISOString() : null, endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null,
    lat: r.lat, lng: r.lng, placeName: r.place_name, url: r.url, source: (r.source === 'devpost' ? 'devpost' : 'luma') as 'luma' | 'devpost',
    hosts: r.hosts ?? [], attendeeCount: r.attendee_count, tags: r.tags ?? [], postCount: r.post_count ?? 0, coverUrl: r.cover_url ?? null, mine: isMine,
  }; });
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
    order by posted_at desc nulls last, created_at desc limit ${Math.min(limit, 30) * 3}`;
  return dedupePosts(rows.map((r) => ({ ...r, author: r.author_handle ?? r.author_name }))).keep.slice(0, Math.min(limit, 30)).map((r) => ({
    url: r.url, embedUrl: normalizePostUrl(r.url)?.embedUrl ?? null, platform: r.platform as EventPost['platform'], author: r.author_name ?? r.author_handle,
    personId: r.person_id, caption: r.caption, postedAt: r.posted_at ? new Date(r.posted_at).toISOString() : null, kind: r.kind as EventPost['kind'],
  }));
}

/** An event by name words (city or not), newest first. */
export async function findEventsByWords(words: string[], limit = 3): Promise<{ id: string; name: string; url: string }[]> {
  if (!words.length) return [];
  return sql()<{ id: string; name: string; url: string }[]>`select id, name, url from events where merged_into is null and name ilike ${'%' + words.join('%') + '%'} order by starts_at desc nulls last limit ${limit}`;
}

export interface Attendee { personId: string; name: string; handle: string | null; url: string | null; role: 'host' | 'judge' | 'participant' | 'guest'; source: string }

/**
 * Everyone our public sources tie to an event: hosts and judges first, then people with a submitted project (Devpost gallery), then Luma guests
 * the host shows publicly. Devpost's own participants list needs a sign-in and is not read, so `registeredCount` (its public count) can be
 * larger than `total`.
 */
export async function listAttendees(eventId: string, o: { limit?: number; offset?: number; q?: string } = {}): Promise<{ total: number; registeredCount: number | null; attendees: Attendee[] } | null> {
  const db = sql();
  const [ev] = await db`select id, attendee_count from events where id = coalesce((select merged_into from events where id = ${eventId}), ${eventId}::uuid)`;
  if (!ev) return null;
  const rows = await db<{ id: string; name: string; devpost: string | null; github: string | null; x: string | null; instagram: string | null; kind: string; evidence: string; source_url: string; confidence: number }[]>`
    select p.id, p.name, p.devpost, p.github, p.x, p.instagram, e.kind, e.evidence, e.source_url, e.confidence
    from edges e join people p on p.id = e.src_id
    where e.src_kind = 'person' and e.dst_kind = 'event' and not e.hidden and not p.hidden and e.evidence <> 'You added this event'
      and e.dst_id in (select id from events where id = ${ev.id} or merged_into = ${ev.id})`;
  const rank = { host: 0, judge: 1, participant: 2, guest: 3 } as const;
  const best = new Map<string, Attendee>();
  for (const r of rows) {
    const role: Attendee['role'] = r.kind === 'hosted' ? 'host' : r.kind === 'role_at' && /^Judge/i.test(r.evidence) ? 'judge' : r.kind === 'attended' && /^Attended /.test(r.evidence) ? 'guest' : r.kind === 'attended' ? 'participant' : 'participant';
    if (r.kind !== 'hosted' && r.kind !== 'role_at' && r.kind !== 'attended') continue;
    const prev = best.get(r.id);
    if (prev && rank[prev.role] <= rank[role]) continue;
    best.set(r.id, { personId: r.id, name: r.name, handle: r.devpost ?? r.github ?? r.instagram ?? r.x ?? null, url: r.devpost ? `https://devpost.com/${r.devpost}` : r.github ? `https://github.com/${r.github}` : null, role, source: r.source_url });
  }
  const q = (o.q ?? '').trim().toLowerCase();
  const all = [...best.values()].filter((a) => !q || a.name.toLowerCase().includes(q)).sort((a, b) => rank[a.role] - rank[b.role] || a.name.localeCompare(b.name));
  const off = Math.max(0, o.offset ?? 0), lim = Math.min(Math.max(o.limit ?? 50, 1), 200);
  return { total: all.length, registeredCount: ev.attendee_count == null && best.size === 0 ? null : Math.max(Number(ev.attendee_count ?? 0), best.size), attendees: all.slice(off, off + lim) };
}
