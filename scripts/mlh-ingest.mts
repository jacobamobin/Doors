// Usage: tsx scripts/mlh-ingest.mts [--dry]   MLH season pages 2023-2027 (public, one request per season): Ontario in-person hackathons.
// A listing that is already stored (same Devpost link, or a similar name within 4 days) only gets its MLH details added; new ones are stored without
// coordinates (MLH gives only the city, and a city centre is not a venue). Re-runnable.
import { isJunkTitle, sql, upsertCityEvent, type LumaListing } from '../packages/core/src/index';
const UA = 'RoomsBot/0.1 (hackathon project; public pages only)';
const dry = process.argv.includes('--dry');
const REGION = /toronto|mississauga|brampton|markham|vaughan|richmond hill|oakville|burlington|oshawa|whitby|pickering|ajax|newmarket|scarborough|north york|etobicoke|waterloo|kitchener|guelph|hamilton|cambridge|goodwood|ontario/i;
const stem = (n: string) => n.toLowerCase().replace(/\b(20\d\d|v\d+|x+i*v*|hackathon|hacks?)\b/g, '').replace(/[^a-z]+/g, '');
const db = sql();
let seen = 0, added = 0, matched = 0; const byYear: Record<string, number> = {}; const devpostLinks: string[] = [];
for (const year of [2023, 2024, 2025, 2026, 2027]) {
  const html = await fetch(`https://mlh.io/seasons/${year}/events`, { headers: { 'User-Agent': UA }, redirect: 'follow' }).then((r) => (r.ok ? r.text() : ''));
  const events: Record<string, any>[] = [];
  for (const key of ['upcomingEvents', 'pastEvents']) {
    const i = html.indexOf(`"${key}":[`); if (i < 0) continue;
    let d = 0, j = i + key.length + 3, start = j;
    for (; j < html.length; j++) { if (html[j] === '[') d++; else if (html[j] === ']' && --d === 0) { j++; break; } }
    try { events.push(...JSON.parse(html.slice(start, j))); } catch { /* skip a malformed block */ }
  }
  for (const e of events) {
    const loc = `${e.location ?? ''} ${e.venueAddress?.city ?? ''}`;
    if (!REGION.test(loc) || e.formatType === 'digital' || isJunkTitle(String(e.name))) continue;
    seen++; byYear[year] = (byYear[year] ?? 0) + 1;
    const site = String(e.websiteUrl ?? '').trim();
    if (/devpost\.com/i.test(site)) devpostLinks.push(site);
    const starts = new Date(e.startsAt).toISOString(), ends = e.endsAt ? new Date(e.endsAt).toISOString() : null;
    const mlh = { name: e.name, url: `https://mlh.io${String(e.url ?? '').replace(/\/prizes$/, '')}`, location: e.location, format: e.formatLabel, organisation: e.organizationName?.trim() ?? null, website: site || null, season: year };
    const cand = await db<{ id: string; name: string; url: string }[]>`select id, name, url from events where merged_into is null and kind = 'hackathon' and starts_at between ${new Date(Date.parse(starts) - 4 * 86400_000).toISOString()} and ${new Date(Date.parse(starts) + 4 * 86400_000).toISOString()}`;
    const hit = cand.find((c) => (site && c.url.replace(/\/$/, '') === site.replace(/\/$/, '')) || (stem(c.name).length > 3 && (stem(c.name) === stem(e.name) || stem(c.name).includes(stem(e.name)) || stem(e.name).includes(stem(c.name)))));
    if (hit) { matched++; if (!dry) await db`update events set event_details = coalesce(event_details, '{}'::jsonb) || ${db.json({ mlh } as never)} where id = ${hit.id}`; continue; }
    if (!site || dry) { if (!site) continue; added++; continue; }
    const l: LumaListing = { apiId: `mlh:${e.slug}`, name: String(e.name), url: site, startsAt: starts, endsAt: ends, lat: null, lng: null, venueName: null, address: null, placeExternalId: null, hosts: [], attendeeCount: null, featuredGuests: [], calendarId: null, calendarName: null, calendarDesc: null, calendarCity: String(e.venueAddress?.city ?? ''), virtual: false, coverUrl: e.backgroundUrl ?? null };
    const id = await upsertCityEvent({ ...l, tags: ['hackathon', 'student'], kind: 'hackathon', source: 'mlh' }, new Map());
    await db`update events set event_details = ${db.json({ mlh, venue: { label: e.location, address: null, public: false } } as never)}, place_name = null where id = ${id}`;
    added++;
  }
}
console.log({ seen, matched, added, byYear, devpostLinksNotYetRead: devpostLinks.length });
process.exit(0);
