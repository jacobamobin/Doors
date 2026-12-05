// Usage: tsx scripts/luma-calendars.mts [--dry] [--all]
// --all: every Luma calendar already behind a visible stored GTA event (full public history), tech events only.
// Reads the PUBLIC Luma calendar pages of chosen hosts (past and upcoming, no sign-in, at most 2 requests in flight) and stores their GTA events as city events.
// Per calendar it reports: events found, GTA ones, new ones, and whether the public feed exposes past events. It never works around a subscriber-only feed.
import { classifyTech, keepArea, isJunkTitle, parseLumaListing, linkPublicPeople, sql, tagsFor, upsertCityEvent, type LumaListing } from '../packages/core/src/index';
const dry = process.argv.includes('--dry');
const all = process.argv.includes('--all');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const API = 'https://api.lu.ma';
let inflight = 0; const q: (() => void)[] = [];
async function get(path: string): Promise<unknown | null> {
  if (inflight >= 2) await new Promise<void>((r) => q.push(r));
  inflight++;
  try {
    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${API}/${path}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } }).catch(() => null);
      if (r && r.ok) return r.json();
      if (r && r.status !== 429 && r.status < 500) return null;
      await new Promise((x) => setTimeout(x, 1500 * 2 ** i));
    }
    return null;
  } finally { inflight--; q.shift()?.(); }
}
const db = sql();
// Seeds: event/calendar slugs (resolved through Luma's public url lookup) and calendars already behind stored events of the named hosts.
const SLUGS = ['hackaistan', 'og0rsa52', 'mj5bmugc', 'spacexai-toronto', 'rootlyhq', 'kzrgy9fz', 'makerslounge', '76roptq8'];
const cals = new Map<string, { name: string; via: string }>();
for (const s of SLUGS) {
  const j = (await get(`url?url=${s}`)) as { data?: { calendar?: { api_id: string; name: string } } } | null;
  const c = j?.data?.calendar; if (c?.api_id) cals.set(c.api_id, { name: c.name, via: s });
}
const byName = await db`select distinct calendar_id, (array_agg(name))[1] as sample from events where calendar_id is not null and merged_into is null and (name ilike '%cursor%' or hosts::text ilike '%cursor%' or hosts::text ilike '%rootly%' or hosts::text ilike '%makers lounge%' or hosts::text ilike '%cscu%' or hosts::text ilike '%stan%') group by calendar_id`;
if (all) for (const r of await db`select calendar_id, (array_agg(name))[1] as sample from events where calendar_id is not null and merged_into is null and city is not null and coalesce(city_hidden, false) = false group by calendar_id`) if (!cals.has(r.calendar_id)) cals.set(r.calendar_id, { name: `(all) ${r.sample}`, via: 'all' });
for (const r of byName) if (!cals.has(r.calendar_id)) cals.set(r.calendar_id, { name: `(from stored event) ${r.sample}`, via: 'stored' });
const placeCache = new Map<string, string>(), personCache = new Map<string, string>();
const report: unknown[] = [];
const WANTED = /rootly|techto|machine learning toronto/i; // stored-event calendars: only hosts named in the brief (plus TechTO and MLTO)
for (const [id, { name, via }] of cals) {
  if (via === 'stored' && !WANTED.test(name)) continue;
  const found = new Map<string, LumaListing>();
  const exposure: Record<string, number> = {};
  for (const period of ['future', 'past'] as const) {
    let cursor: string | null = null;
    for (let p = 0; p < 40; p++) {
      const j = await get(`calendar/get-items?calendar_api_id=${id}&period=${period}&pagination_limit=50${cursor ? `&pagination_cursor=${encodeURIComponent(cursor)}` : ''}`);
      if (!j) break;
      const { items, next } = parseLumaListing(j);
      for (const l of items) found.set(l.apiId, l);
      exposure[period] = (exposure[period] ?? 0) + items.length;
      if (!next) break; cursor = next;
    }
  }
  const gta = [...found.values()].filter((l) => l.lat != null && l.lng != null && !l.virtual && keepArea(l.lat, l.lng!, false) && !isJunkTitle(l.name) && (!all || classifyTech(l) !== 'no'));
  const known = new Set((await db`select url from events where merged_into is null and url = any(${gta.map((l) => l.url)})`).map((r) => r.url as string));
  const fresh = gta.filter((l) => !known.has(l.url));
  if (!dry) for (const l of gta) {
    const tags = tagsFor(l);
    const eid = await upsertCityEvent({ ...l, tags, kind: tags.includes('hackathon') ? 'hackathon' : 'meetup' }, placeCache);
    await linkPublicPeople(eid, l, personCache).catch(() => {});
  }
  const row = { calendar: `https://luma.com/calendar/${id}`, name, via, found: found.size, gta: gta.length, new: fresh.length, publicFuture: exposure.future ?? 0, publicPast: exposure.past ?? 0 };
  report.push(row); console.log(JSON.stringify(row));
}
console.log(dry ? 'dry run: nothing stored' : 'stored');
process.exit(0);
