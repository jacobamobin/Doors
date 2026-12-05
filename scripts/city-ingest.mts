// Usage: tsx scripts/city-ingest.mts [--from=2025-12-01] [--days=240] [--no-devpost] [--no-qwen]
// Reads public Luma discover/calendar feeds (no sign-in, at most 4 requests in flight) and Devpost's public hackathon list, and stores
// Toronto-area tech events as city events. Idempotent: re-running updates rows by URL. No session is touched, no job is queued.
import { classifyTech, wrongCity, qwenTech, geocodeText, inScope, keepArea, isHackathon, isJunkTitle, linkPublicPeople, parseLumaListing, sql, tagsFor, TORONTO, WATERLOO, upsertCityEvent, type LumaListing } from '../packages/core/src/index';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const FROM = Date.parse(arg('from', '2025-12-01'));
const TO = Date.now() + Number(arg('days', '240')) * 86400_000;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const API = 'https://api.lu.ma';
const stats = { requests: 0, retries: 0 };

let inflight = 0; const q: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (inflight >= 4) await new Promise<void>((r) => q.push(r));
  inflight++;
  try { return await fn(); } finally { inflight--; q.shift()?.(); }
}
async function get(path: string): Promise<unknown | null> {
  return slot(async () => {
    for (let i = 0; i < 4; i++) {
      stats.requests++;
      const r = await fetch(`${API}/${path}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } }).catch(() => null);
      if (r && r.ok) return r.json();
      if (r && r.status !== 429 && r.status < 500) return null;
      stats.retries++; await new Promise((x) => setTimeout(x, 1000 * 2 ** i));
    }
    return null;
  });
}

const all = new Map<string, LumaListing & { origin: string }>();
const add = (items: LumaListing[], origin: string) => { for (const l of items) if (!all.has(l.apiId)) all.set(l.apiId, { ...l, origin }); };

async function paged(base: string, origin: string, stop: (l: LumaListing) => boolean, maxPages = 150) {
  let cursor: string | null = null;
  for (let p = 0; p < maxPages; p++) {
    const j = await get(`${base}${cursor ? `&pagination_cursor=${encodeURIComponent(cursor)}` : ''}`);
    if (!j) return;
    const { items, next } = parseLumaListing(j);
    add(items, origin);
    if (!next || (items.length && items.every(stop))) return;
    cursor = next;
  }
}

// 1. Upcoming events around Toronto and Waterloo (the discover geo feed is chronological).
// Tiles over the GTA box (43.4..44.3 N, -80.0..-78.7 W): the feed is "near this point", so one request chain per tile.
const TILES = [['toronto', TORONTO], ['waterloo', WATERLOO], ['mississauga', { lat: 43.59, lng: -79.64 }], ['brampton', { lat: 43.73, lng: -79.76 }], ['vaughan', { lat: 43.84, lng: -79.5 }], ['markham', { lat: 43.86, lng: -79.34 }],
  ['oakville', { lat: 43.45, lng: -79.68 }], ['burlington', { lat: 43.33, lng: -79.8 }], ['hamilton', { lat: 43.26, lng: -79.87 }], ['oshawa', { lat: 43.9, lng: -78.86 }], ['newmarket', { lat: 44.06, lng: -79.46 }], ['scarborough', { lat: 43.77, lng: -79.23 }], ['guelph', { lat: 43.55, lng: -80.25 }]] as const;
for (const [label, c] of TILES)
  await paged(`discover/get-paginated-events?latitude=${c.lat}&longitude=${c.lng}&pagination_limit=50`, `discover:${label}`, (l) => Date.parse(l.startsAt ?? '') > TO);
console.log('upcoming feed:', all.size);

// 2. Featured calendars of the Toronto discover place, seed calendars by slug, and the calendars behind every tech event seen so far.
const calendars = new Map<string, string>();
const boot = (await get('discover/bootstrap-page?featured_place_api_id=discplace-Cx3JMS6vXKAbhV5')) as { calendars?: { calendar: { api_id: string; name: string } }[] } | null;
for (const c of boot?.calendars ?? []) calendars.set(c.calendar.api_id, c.calendar.name);
const SEEDS = ['techto', 'torontotechweek', 'makerslounge', 'stan', 'stanevents', 'ai-tinkerers-toronto', 'aitinkerers', 'spacexsi-community', 'praktikai', 'buildclub', 'gdg-toronto', 'gdg-waterloo', 'hackthe6ix', 'uoftai', 'cscu', 'utmist', 'torontoai', 'toronto-tech', 'startupgrind-toronto', 'waterlooai'];
let seedHits = 0;
for (const s of SEEDS) {
  const j = (await get(`url?url=${s}`)) as { kind?: string; data?: { calendar?: { api_id: string; name: string } } } | null;
  if (j?.kind === 'calendar' && j.data?.calendar?.api_id) { calendars.set(j.data.calendar.api_id, j.data.calendar.name); seedHits++; }
}
for (const l of all.values()) if (l.calendarId && l.lat != null && keepArea(l.lat, l.lng!, false) && classifyTech(l) === 'tech') calendars.set(l.calendarId, l.calendarName ?? l.calendarId);
console.log(`calendars: ${calendars.size} (seed slugs resolved: ${seedHits}/${SEEDS.length})`);

// 3. History and future of each calendar, until before the start date. Round 2 and 3 read the calendars behind the GTA tech events found so far.
let done = 0;
const readCal = async (id: string) => {
  await paged(`calendar/get-items?calendar_api_id=${id}&period=past&pagination_limit=50`, `calendar:${id}`, (l) => Date.parse(l.startsAt ?? '') < FROM, 20);
  await paged(`calendar/get-items?calendar_api_id=${id}&period=future&pagination_limit=50`, `calendar:${id}`, (l) => Date.parse(l.startsAt ?? '') > TO, 10);
  if (++done % 25 === 0) console.log(`  calendars read ${done}, events ${all.size}`);
};
const readSet = new Set<string>();
for (let round = 0; round < 3; round++) {
  const todo = [...calendars.keys()].filter((id) => !readSet.has(id));
  if (!todo.length) break;
  todo.forEach((id) => readSet.add(id));
  await Promise.all(todo.map(readCal));
  for (const l of all.values()) if (l.calendarId && l.lat != null && keepArea(l.lat, l.lng!, false) && classifyTech(l) !== 'no' && !calendars.has(l.calendarId)) calendars.set(l.calendarId, l.calendarName ?? l.calendarId);
  console.log(`round ${round + 1}: calendars ${calendars.size}, events ${all.size}`);
}
console.log('events found before filters:', all.size, 'requests:', stats.requests);

if (process.argv.includes('--covers-only')) {
  let c = 0; const db = sql();
  for (const l of all.values()) if (l.coverUrl) { const r = await db`update events set cover_url = ${l.coverUrl} where url = ${l.url} and cover_url is distinct from ${l.coverUrl} returning id`; c += r.length; }
  console.log('cover images stored:', c); await db.end(); process.exit(0);
}
// 4. Scope and classification.
const scoped = [...all.values()].filter((l) => !wrongCity(l.name, null) && l.lat != null && !l.virtual && !isJunkTitle(l.name) && keepArea(l.lat, l.lng!, isHackathon(l.name)) && l.startsAt && Date.parse(l.startsAt) >= FROM && Date.parse(l.startsAt) <= TO);
const verdict = new Map<string, boolean>();
const unclear: typeof scoped = [];
for (const l of scoped) { const v = classifyTech(l); if (v === 'unclear') unclear.push(l); else verdict.set(l.apiId, v === 'tech'); }
let qwenUsed = 0;
if (!process.argv.includes('--no-qwen') && process.env.QWEN_BASE_URL) {
  for (let i = 0; i < unclear.length; i += 25) {
    const batch = unclear.slice(i, i + 25);
    try {
      const out = await qwenTech(batch.map((l) => `${l.name} (calendar: ${l.calendarName ?? 'none'})`));
      batch.forEach((l, n) => verdict.set(l.apiId, out[n])); qwenUsed += batch.length;
    } catch { batch.forEach((l) => verdict.set(l.apiId, false)); }
  }
} else unclear.forEach((l) => verdict.set(l.apiId, false));
const keep = scoped.filter((l) => verdict.get(l.apiId));
console.log(`in scope ${scoped.length}, tech ${keep.length} (rule ${scoped.length - unclear.length}, Qwen asked about ${qwenUsed})`);

// 5. Store.
const placeCache = new Map<string, string>(), personCache = new Map<string, string>();
const bySource: Record<string, number> = {}, byMonth: Record<string, number> = {};
let n = 0;
async function worker(list: typeof keep) {
  for (let l = list.pop(); l; l = list.pop()) {
    const tags = tagsFor(l);
    const id = await upsertCityEvent({ ...l, tags, kind: tags.includes('hackathon') ? 'hackathon' : 'meetup' }, placeCache);
    await linkPublicPeople(id, l, personCache).catch((e) => console.error('people failed', l.url, String(e).slice(0, 80)));
    const src = l.origin.startsWith('discover') ? l.origin : 'calendar'; bySource[src] = (bySource[src] ?? 0) + 1;
    const m = l.startsAt!.slice(0, 7); byMonth[m] = (byMonth[m] ?? 0) + 1;
    if (++n % 100 === 0) console.log(`  stored ${n}/${keep.length}`);
  }
}
const list = [...keep];
await Promise.all(Array.from({ length: 6 }, () => worker(list)));

// 6. Devpost hackathons (the public listing has a location text but no coordinates; unplaced ones are skipped).
let devpost = 0;
if (!process.argv.includes('--no-devpost')) {
  const seen = new Set<string>();
  for (const term of ['toronto', 'waterloo', 'mississauga', 'ontario']) for (const status of ['upcoming', 'open', 'ended']) for (let page = 1; page <= 6; page++) {
    const r = await slot(() => fetch(`https://devpost.com/api/hackathons?search=${term}&status[]=${status}&page=${page}&per_page=30`, { headers: { 'User-Agent': UA, Accept: 'application/json' } }).then((x) => (x.ok ? x.json() : null)).catch(() => null)) as { hackathons?: any[] } | null; // eslint-disable-line @typescript-eslint/no-explicit-any
    const hs = r?.hackathons ?? [];
    for (const h of hs) {
      const loc = String(h.displayed_location?.location ?? '');
      if (seen.has(h.url) || !loc || /online|virtual/i.test(loc)) continue;
      seen.add(h.url);
      const dates = String(h.submission_period_dates ?? '');
      const start = Date.parse(dates.replace(/(\w+ \d+)\s*-\s*\d+,\s*(\d{4})/, '$1, $2').replace(/(\w+ \d+)\s*-\s*(\w+ \d+),\s*(\d{4})/, '$1, $3'));
      if (!Number.isFinite(start) || start < FROM || start > TO) continue;
      const place = await geocodeText(/toronto|waterloo|mississauga|ontario/i.test(loc) ? loc : `${loc}, ${term}`).catch(() => null);
      if (!place || !inScope(place.lat, place.lng) || isJunkTitle(String(h.title)) || wrongCity(String(h.title), loc)) continue;
      const url = String(h.url).replace(/\/$/, '');
      const l: LumaListing = { apiId: `devpost:${h.id}`, name: String(h.title), url, startsAt: new Date(start).toISOString(), endsAt: null, lat: place.lat, lng: place.lng, venueName: loc, address: place.address, placeExternalId: place.externalId, hosts: [], attendeeCount: h.registrations_count ?? null, featuredGuests: [], calendarId: null, calendarName: null, calendarDesc: null, calendarCity: null, virtual: false };
      await upsertCityEvent({ ...l, tags: ['hackathon', ...tagsFor(l).filter((t) => t !== 'hackathon')], kind: 'hackathon', source: 'devpost' }, placeCache);
      devpost++; bySource.devpost = (bySource.devpost ?? 0) + 1; const m = l.startsAt!.slice(0, 7); byMonth[m] = (byMonth[m] ?? 0) + 1;
    }
    if (hs.length < 30) break;
  }
}
console.log(`stored ${n} Luma events and ${devpost} Devpost hackathons; people linked ${personCache.size}`);
console.log('by source', bySource); console.log('by month', Object.fromEntries(Object.entries(byMonth).sort()));
const [t] = await sql()`select count(*)::int total from events where city`; console.log('city events in db:', t.total, 'requests to lu.ma:', stats.requests, 'retries:', stats.retries);
await sql().end();
