// Usage: tsx scripts/ingest-eb-meetup.mts [--only=eventbrite|meetup] [--dry]
// Public pages only, plain fetch, at most 4 in flight, 429 backoff. Eventbrite: search pages by city and category (JSON-LD, upcoming only).
// Meetup: tech groups found through the public group finder, then each group's upcoming and recent past events (title, description, venue, going count).
// Events already stored from another source (same day, similar name) are skipped. Descriptions are trimmed to 4,000 characters.
import { classifyTech, geocodeText, keepArea, isHackathon, isJunkTitle, sql, tagsFor, upsertCityEvent, type LumaListing } from '../packages/core/src/index';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7); const dry = process.argv.includes('--dry');
const db = sql(); const placeCache = new Map<string, string>();
let inflight = 0; const waiters: (() => void)[] = [];
async function get(url: string): Promise<string | null> {
  for (let a = 0; a < 4; a++) {
    if (inflight >= 4) await new Promise<void>((r) => waiters.push(r));
    inflight++;
    const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' }).catch(() => null);
    inflight--; waiters.shift()?.();
    if (!r) { await new Promise((x) => setTimeout(x, 1500 * (a + 1))); continue; }
    if (r.status === 429 || r.status === 403 || r.status >= 500) { await new Promise((x) => setTimeout(x, 5000 * (a + 1))); continue; }
    return r.ok ? r.text() : null;
  }
  return null;
}
const stem = (n: string) => n.toLowerCase().replace(/\b(20\d\d|toronto|meetup|tickets?)\b/g, '').replace(/[^a-z0-9]+/g, '');
async function seenElsewhere(name: string, startsAt: string): Promise<boolean> {
  const t = Date.parse(startsAt);
  const rows = await db<{ name: string }[]>`select name from events where merged_into is null and starts_at between ${new Date(t - 30 * 3600_000).toISOString()} and ${new Date(t + 30 * 3600_000).toISOString()}`;
  const s = stem(name); return s.length > 4 && rows.some((r) => { const o = stem(r.name); return o === s || (o.length > 8 && (o.includes(s) || s.includes(o))); });
}
/** "2026-12-11" at Toronto midnight. */
function torontoMidnight(d: string): string {
  for (const off of ['-04:00', '-05:00']) { const t = new Date(`${d}T00:00:00${off}`); const h = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(t); if (h === '00') return t.toISOString(); }
  return new Date(`${d}T05:00:00Z`).toISOString();
}
const FROM = Date.now() - 3 * 365 * 86400_000; // last three years only
const sample = process.argv.includes('--sample');
const keptTitles: Record<string, string[]> = { eventbrite: [], meetup: [] }, droppedTitles: Record<string, string[]> = { eventbrite: [], meetup: [] };
const note = (arr: string[], t: string) => { if (arr.length < 400) arr.push(t); };
const stats: Record<string, number> = { eventbrite: 0, meetup: 0, skippedDuplicate: 0, skippedNotTech: 0, skippedOutside: 0, noVenue: 0, skippedOld: 0, skippedUnclear: 0 };
const byYear: Record<string, number> = {};
const decode = (t: string) => t.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
// Spam conferences, kids' camps, job fairs and expos are not the tech events people go to meet others.
const JUNK = /international conference|global conference|world conference|\bgrades?\s*\d|\bkids?\b|\bcamp\b|job fair|career fair|\bexpo\b|technology expo|webinar|pharmac|civil and architectural/i;
async function store(source: string, e: { name: string; url: string; startsAt: string; endsAt: string | null; lat: number; lng: number; venue: string | null; address: string | null; image: string | null; host: string | null; count: number | null; description: string | null }) {
  e = { ...e, name: decode(e.name) };
  if (isJunkTitle(e.name) || JUNK.test(e.name)) { stats.skippedUnclear++; note(droppedTitles[source], `${e.name} [junk]`); return; }
  if (!keepArea(e.lat, e.lng, isHackathon(e.name))) { stats.skippedOutside++; return; }
  const l = { apiId: `${source}:${e.url}`, name: e.name, url: e.url, startsAt: e.startsAt, endsAt: e.endsAt, lat: e.lat, lng: e.lng, venueName: e.venue, address: e.address, placeExternalId: null, hosts: e.host ? [{ name: e.host, url: null, lumaId: null, instagram: null, x: null, headline: null, photoUrl: null }] : [], attendeeCount: e.count, featuredGuests: [], calendarId: null, calendarName: null, calendarDesc: null, calendarCity: null, virtual: false, coverUrl: e.image } as LumaListing;
  if (Date.parse(e.startsAt) < FROM) { stats.skippedOld++; return; }
  // Strict: the event itself must be clearly tech (startup, hackathon, AI, dev, design, data). A Meetup group named like a tech group also counts.
  const verdict = classifyTech(l);
  const ok = verdict === 'tech' || (source === 'meetup' && !!e.host && classifyTech({ name: e.host, calendarName: null, calendarDesc: null }) === 'tech' && verdict !== 'no');
  if (!ok) { verdict === 'no' ? stats.skippedNotTech++ : stats.skippedUnclear++; note(droppedTitles[source], `${e.name} [${e.startsAt.slice(0, 7)}]`); return; }
  if (await seenElsewhere(e.name, e.startsAt)) { stats.skippedDuplicate++; return; }
  note(keptTitles[source], `${e.name} [${e.startsAt.slice(0, 7)}]`);
  if (dry) { stats[source]++; return; }
  const tags = tagsFor(l);
  const id = await upsertCityEvent({ ...l, tags: [...new Set([...tags, source])], kind: tags.includes('hackathon') ? 'hackathon' : 'meetup', source }, placeCache);
  if (e.description) await db`update events set description = ${e.description.slice(0, 4000)} where id = ${id}`;
  stats[source]++; byYear[e.startsAt.slice(0, 4)] = (byYear[e.startsAt.slice(0, 4)] ?? 0) + 1;
}

// ---- Eventbrite ----
if (!only || only === 'eventbrite') {
  const CITIES = ['toronto', 'mississauga', 'brampton', 'markham', 'vaughan', 'richmond-hill', 'oakville', 'burlington', 'hamilton', 'oshawa', 'newmarket', 'scarborough', 'etobicoke', 'north-york', 'waterloo', 'kitchener'];
  for (const city of CITIES) for (const cat of ['science-and-tech', 'business']) {
    let pages = 1;
    for (let page = 1; page <= pages && page <= 8; page++) {
      const html = await get(`https://www.eventbrite.ca/d/canada--${city}/${cat}--events/?page=${page}`); if (!html) break;
      pages = Number(html.match(/"page_count":(\d+)/)?.[1] ?? 1);
      for (const m of html.matchAll(/<script type="application\/ld\+json">\s*(\{"@context":"https:\/\/schema\.org","@type":"ItemList".*?)<\/script>/gs)) {
        let list: { item?: Record<string, any> }[] = []; try { list = JSON.parse(m[1]).itemListElement ?? []; } catch { continue; }
        for (const { item: it } of list) {
          if (!it?.name || !it.startDate || !it.location?.geo || it.eventAttendanceMode?.includes('Online')) { stats.noVenue++; continue; }
          const startsAt = /T/.test(it.startDate) ? new Date(it.startDate).toISOString() : torontoMidnight(it.startDate);
          const endsAt = it.endDate ? (/T/.test(it.endDate) ? new Date(it.endDate).toISOString() : null) : null;
          await store('eventbrite', { name: String(it.name), url: String(it.url).split('?')[0], startsAt, endsAt, lat: Number(it.location.geo.latitude), lng: Number(it.location.geo.longitude), venue: it.location.name ?? null, address: [it.location.address?.streetAddress, it.location.address?.addressLocality].filter(Boolean).join(', ') || null, image: it.image ?? null, host: it.organizer?.name ?? null, count: null, description: it.description ?? null });
        }
      }
    }
  }
  console.log('eventbrite done', { ...stats });
}

// ---- Meetup ----
if (!only || only === 'meetup') {
  const groups = new Map<string, { name: string; members: number }>();
  const LOCS = ['Toronto', 'Mississauga', 'Brampton', 'Markham', 'Oakville', 'Hamilton'];
  const KEYS = ['tech', 'ai', 'developer', 'startup', 'data', 'python', 'javascript', 'product', 'cloud', 'security', 'hackathon', 'machine learning', 'web3', 'design', 'engineering'];
  for (const loc of LOCS) for (const kw of KEYS) {
    const html = await get(`https://www.meetup.com/find/?keywords=${encodeURIComponent(kw)}&location=ca--on--${loc}&source=GROUPS`); if (!html) continue;
    const nd = html.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s)?.[1]; if (!nd) continue;
    const ap = JSON.parse(nd).props?.pageProps?.__APOLLO_STATE__ ?? {};
    for (const [k, v] of Object.entries<any>(ap)) if (k.startsWith('Group:') && v.link && !v.isPrivate && (v.stats?.memberCounts?.all ?? 0) >= 300) groups.set(v.link.replace(/\/$/, ''), { name: v.name, members: v.stats.memberCounts.all });
  }
  console.log('meetup groups found', groups.size);
  const venues = new Map<string, { lat: number; lng: number } | null>();
  let n = 0;
  for (const [link, g] of groups) for (const path of ['/events/', '/events/?type=past']) {
    const html = await get(link + path); if (!html) continue;
    const nd = html.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s)?.[1]; if (!nd) continue;
    const ap = JSON.parse(nd).props?.pageProps?.__APOLLO_STATE__ ?? {};
    for (const [k, ev] of Object.entries<any>(ap)) {
      if (!k.startsWith('Event:') || !ev.title || !ev.dateTime || ev.isOnline || ev.status === 'CANCELLED') continue;
      const vref = ev.venue?.__ref ? ap[ev.venue.__ref] : ev.venue; if (!vref?.address) { stats.noVenue++; continue; }
      let c = venues.get(vref.address);
      if (c === undefined) { c = await geocodeText(`${vref.name ?? ''}, ${vref.address}`).catch(() => null) ?? await geocodeText(vref.address).catch(() => null); venues.set(vref.address, c); }
      if (!c) { stats.noVenue++; continue; }
      const photo = ev.featuredEventPhoto?.__ref ? ap[ev.featuredEventPhoto.__ref] : null;
      await store('meetup', { name: ev.title, url: String(ev.eventUrl).split('?')[0], startsAt: new Date(ev.dateTime).toISOString(), endsAt: ev.endTime ? new Date(ev.endTime).toISOString() : null, lat: c.lat, lng: c.lng, venue: vref.name ?? null, address: vref.address, image: photo?.highResUrl ?? null, host: g.name, count: ev.going?.totalCount ?? null, description: ev.description ?? null });
    }
    if (++n % 20 === 0) console.log(`  meetup pages ${n}`, { ...stats });
  }
}
console.log('done', { ...stats }, byYear);
const pick = (xs: string[], n: number) => xs.filter((_, i) => i % Math.max(1, Math.floor(xs.length / n)) === 0).slice(0, n);
for (const src of ['eventbrite', 'meetup']) if (!only || only === src) console.log(`\n${src}: kept ${keptTitles[src].length}, dropped ${droppedTitles[src].length}\nKEPT:\n  ${pick(keptTitles[src], 15).join('\n  ')}\nDROPPED:\n  ${pick(droppedTitles[src], 15).join('\n  ')}`);
process.exit(0);
