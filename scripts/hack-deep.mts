// Usage: tsx scripts/hack-deep.mts [--discover] [--only=substring] [--limit=N] [--no-projects]
// Deep read of public Devpost hackathons around Toronto and the GTA, 2023 to 2027: venue with coordinates (Photon; none when the page states no venue),
// sponsors with tiers, prize tracks, judges, every gallery project with team, tagline, built-with and links, and which prizes it won.
// Plain fetch only (4 in flight, 429 backoff); parsed pages are cached in `sources` so nothing is fetched twice. Re-runnable.
import { addEdge, fetchPage, tidyName, findPersonByNameRole, parseGalleryCards, parseHackPage, parseProjectExtra, geocodeText, sql, upsertCityEvent, upsertPerson, isHackathon, isJunkTitle, type LumaListing } from '../packages/core/src/index';
const UA = 'RoomsBot/0.1 (hackathon project; public pages only)';
const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const db = sql();

// ---- polite fetch with a parsed-JSON cache in `sources` ----
let inflight = 0; const waiters: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> { if (inflight >= 4) await new Promise<void>((r) => waiters.push(r)); inflight++; try { return await fn(); } finally { inflight--; waiters.shift()?.(); } }
async function get(url: string): Promise<string | null> {
  for (let a = 0; a < 4; a++) {
    const r = await slot(() => fetch(url, { headers: { 'User-Agent': UA}, redirect: 'follow' }).catch(() => null));
    if (!r) { await new Promise((x) => setTimeout(x, 1500 * (a + 1))); continue; }
    if (r.status === 429 || r.status === 403) { await new Promise((x) => setTimeout(x, 4000 * (a + 1))); continue; }
    if (!r.ok) return null;
    return r.text();
  }
  return null;
}
async function cached<T>(url: string, make: (html: string) => T): Promise<T | null> {
  const [hit] = await db`select markdown from sources where url = ${'parsed:' + url}`;
  if (hit?.markdown) return JSON.parse(hit.markdown) as T;
  const html = await get(url); if (html == null) return null;
  const v = make(html);
  await db`insert into sources (url, host, title, html, markdown, fetched_at) values (${'parsed:' + url}, ${new URL(url).host}, 'parsed', '', ${JSON.stringify(v)}, now()) on conflict (url) do update set markdown = excluded.markdown, fetched_at = now()`;
  return v;
}

// ---- 1. which hackathons ----
const CITIES = ['toronto', 'mississauga', 'brampton', 'markham', 'vaughan', 'richmond hill', 'oakville', 'burlington', 'oshawa', 'whitby', 'pickering', 'ajax', 'newmarket', 'scarborough', 'north york', 'etobicoke', 'waterloo', 'kitchener', 'guelph', 'hamilton', 'cambridge', 'london', 'ontario',
  'university of toronto', 'uoft', 'toronto metropolitan', 'tmu', 'york university', 'ocad', 'ontario tech', 'sheridan', 'seneca', 'humber', 'george brown', 'centennial', 'mcmaster', 'laurier'];
const REGION = /toronto|mississauga|brampton|markham|vaughan|richmond hill|oakville|burlington|oshawa|whitby|pickering|ajax|newmarket|scarborough|north york|etobicoke|waterloo|kitchener|guelph|hamilton|cambridge|goodwood|ontario|, on\b|\bON\b/i;
const urls = new Map<string, { title: string; loc: string; dates: string; count: number | null }>();
if (process.argv.includes('--discover')) {
  for (const term of CITIES) for (const status of ['upcoming', 'open', 'ended']) for (let page = 1; page <= 8; page++) {
    const txt = await get(`https://devpost.com/api/hackathons?search=${encodeURIComponent(term)}&status[]=${status}&page=${page}&per_page=30`);
    const hs = (txt ? JSON.parse(txt) : {}).hackathons ?? [];
    for (const h of hs) {
      const loc = String(h.displayed_location?.location ?? ''); const yr = Number(String(h.submission_period_dates ?? '').match(/(20\d\d)/)?.[1]);
      if (!loc || /online|virtual/i.test(loc) || !REGION.test(loc) || yr < 2023 || yr > 2027 || isJunkTitle(String(h.title))) continue;
      urls.set(String(h.url).replace(/\/$/, '') + '/', { title: String(h.title), loc, dates: String(h.submission_period_dates), count: h.registrations_count ?? null });
    }
    if (hs.length < 30) break;
  }
  console.log('discovered', urls.size, 'regional Devpost hackathons 2023-2027');
}
const known = await db<{ url: string }[]>`select url from events where merged_into is null and kind = 'hackathon' and url like '%.devpost.com%' and (city or lat is not null or id in (select dst_id from edges where kind = 'role_at'))`;
for (const k of known) if (!urls.has(k.url)) urls.set(k.url.replace(/\/?$/, '/'), { title: '', loc: '', dates: '', count: null });
let list = [...urls.keys()].filter((u) => !arg('only') || u.includes(arg('only')!));
if (arg('limit')) list = list.slice(0, Number(arg('limit')));
console.log('hackathons to read', list.length);

// ---- 2. one hackathon ----
// Venues the organisers confirmed that the Devpost page does not state (private residences): the town centre, never downtown.
const OVERRIDE: Record<string, { label: string; lat: number; lng: number }> = {
  'soon-hackathon': { label: 'Private residence, Goodwood, Ontario', lat: 44.0372, lng: -79.1961 },
  'soon-hackathon-f26': { label: 'Newmarket, Ontario', lat: 44.0592, lng: -79.4613 },
};
async function geo(venue: string | null, address: string | null) {
  if (!venue && !address) return null;
  for (const t of [venue && address ? `${venue}, ${address}` : null, address, venue].filter(Boolean) as string[]) {
    const p = await geocodeText(t).catch(() => null); if (p && p.lat > 43.0 && p.lat < 45 && p.lng > -81 && p.lng < -78) return { lat: p.lat, lng: p.lng, placeId: p.id, name: venue ?? p.name };
  }
  // A town-level point for a venue that is not public (a private residence): the town centre, never downtown.
  if (address) {
    const j = JSON.parse((await fetchPage(`https://photon.komoot.io/api?q=${encodeURIComponent(address.replace(/\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/, ''))}&limit=1`)).html) as { features?: { geometry: { coordinates: [number, number] } }[] };
    const c = j.features?.[0]?.geometry?.coordinates; if (c) return { lat: c[1], lng: c[0], placeId: null, name: venue ?? address };
  }
  return null;
}
const stats = { hackathons: 0, projects: 0, people: 0, sponsors: 0, judges: 0, missing: [] as string[] };
async function one(url: string, meta: { title: string; loc: string; dates: string; count: number | null }) {
  const page = await cached(url, parseHackPage); if (!page) { stats.missing.push(url); return; }
  const sub = url.match(/https:\/\/([^.]+)\.devpost/)![1];
  const [row] = await db<{ id: string; name: string; starts_at: Date | null; ends_at: Date | null; place_name: string | null; lat: number | null }[]>`select id, name, starts_at, ends_at, place_name, lat from events where url in (${url}, ${url.replace(/\/$/, '')}) and merged_into is null limit 1`;
  const ov = OVERRIDE[sub];
  if (ov) { page.venueText = ov.label; page.address = ov.label; }
  const g = ov ? { lat: ov.lat, lng: ov.lng, placeId: null as string | null, name: ov.label } : ((page.inPerson === false || /^online/i.test(page.venueText ?? '')) ? null : await geo(page.venueText, page.address));
  let id = row?.id;
  const title = row?.name ?? meta.title ?? sub;
  if (!id) {
    const startsAt = (() => { const t = Date.parse((page.dates ?? '').replace(/\s*[–-]\s*(?:[A-Z][a-z]+ )?\d+/, '')); return Number.isFinite(t) ? new Date(t).toISOString() : null; })();
    if (!startsAt || !title) { stats.missing.push(url); return; }
    const l: LumaListing = { apiId: `devpost:${sub}`, name: title, url, startsAt, endsAt: null, lat: g?.lat ?? null, lng: g?.lng ?? null, venueName: page.venueText, address: page.address, placeExternalId: null, hosts: [], attendeeCount: page.participants, featuredGuests: [], calendarId: null, calendarName: null, calendarDesc: null, calendarCity: null, virtual: !g };
    id = await upsertCityEvent({ ...l, tags: ['hackathon'], kind: 'hackathon', source: 'devpost' }, new Map());
    if (!g) await db`update events set lat = null, lng = null where id = ${id}`;
  } else {
    await db`update events set place_name = coalesce(${page.venueText}, place_name), attendee_count = coalesce(${page.participants}, attendee_count),
      lat = ${g?.lat ?? null}, lng = ${g?.lng ?? null}, place_id = ${g?.placeId ?? null} where id = ${id}`;
  }
  const details = { sponsors: page.sponsors.map((s) => ({ name: s.name, tier: s.tier, url: s.url, logoUrl: s.logoUrl })), tracks: page.prizes.map((p) => ({ name: p.name, prize: p.text ?? p.value, winners: p.winners, sponsored: p.sponsored })), judges: page.judges, themes: page.themes, venue: { label: page.venueText, address: page.address, public: g != null }, dates: page.dates, registered: page.participants, source: url };
  await db`update events set event_details = ${db.json(details as never)}, city = true, source = coalesce(source, 'devpost') where id = ${id}`;
  stats.hackathons++; stats.sponsors += page.sponsors.length;
  // Judges: public named roles stated by the page itself.
  for (const j of page.judges.filter((x) => !/judging|judges|mentor|panel|committee|\btb[ad]\b|organi[sz]er|sponsor|team\b/i.test(x.name) && x.name.includes(' '))) {
    const person = (await findPersonByNameRole(j.name, j.title)) ?? await upsertPerson({ name: j.name, headline: j.title, publicRole: j.title ? `Judge: ${j.title}` : 'Judge', confidence: 0.9 }, url);
    await addEdge({ src: { kind: 'person', id: person.id }, dst: { kind: 'event', id }, kind: 'role_at', evidence: `Judge at ${title}${j.title ? `: ${j.title}` : ''}`, sourceUrl: url, confidence: 0.9 });
    stats.judges++;
  }
  // The gallery: every page.
  const pids: { id: string; slug: string; has: boolean }[] = [];
  for (let n = 1; n <= 60; n++) {
    const gp = await cached(`${url}project-gallery?page=${n}`, parseGalleryCards); if (!gp) break;
    const cards = gp.cards; if (!cards.length) break;
    // Bulk writes: one statement per table per gallery page.
    const prj = await db<{ id: string; slug: string; built_with: string[] }[]>`insert into projects (event_id, slug, name, tagline, url, prizes, winner, thumb_url)
      select ${id}, x.slug, x.name, x.tagline, 'https://devpost.com/software/' || x.slug, case when x.award = '' then '{}'::text[] else string_to_array(x.award, '||') end, x.winner::boolean, x.thumb
      from unnest(${cards.map((c) => c.slug)}::text[], ${cards.map((c) => c.name)}::text[], ${cards.map((c) => c.tagline)}::text[], ${cards.map((c) => c.awards.join('||'))}::text[], ${cards.map((c) => String(c.winner))}::text[], ${cards.map((c) => c.thumb)}::text[]) as x(slug, name, tagline, award, winner, thumb)
      on conflict (event_id, slug) do update set name = excluded.name, tagline = excluded.tagline, prizes = excluded.prizes, winner = excluded.winner, thumb_url = excluded.thumb_url returning id, slug, built_with`;
    const pidOf = new Map(prj.map((r) => [r.slug, r.id]));
    for (const r of prj) pids.push({ id: r.id, slug: r.slug, has: (r.built_with ?? []).length > 0 });
    const members = new Map<string, { name: string; photoUrl: string | null }>();
    for (const c of cards) for (const t of c.team) members.set(t.username.toLowerCase(), { name: tidyName(t.name, t.username), photoUrl: t.photoUrl });
    const handles = [...members.keys()];
    if (handles.length) {
      await db`insert into people (name, devpost, photo_url, confidence) select x.name, x.h, x.photo, 0.9 from unnest(${handles.map((h) => members.get(h)!.name)}::text[], ${handles}::text[], ${handles.map((h) => members.get(h)!.photoUrl)}::text[]) as x(name, h, photo)
        on conflict (lower(devpost)) where devpost is not null do nothing`;
      const ppl = await db<{ id: string; h: string }[]>`select id, lower(devpost) as h from people where lower(devpost) = any(${handles}::text[])`;
      const personOf = new Map(ppl.map((r) => [r.h, r.id]));
      const rows = cards.flatMap((c) => c.team.map((t) => ({ pr: pidOf.get(c.slug)!, pe: personOf.get(t.username.toLowerCase()), name: c.name, slug: c.slug }))).filter((r) => r.pr && r.pe);
      if (rows.length) {
        await db`insert into project_members (project_id, person_id) select * from unnest(${rows.map((r) => r.pr)}::uuid[], ${rows.map((r) => r.pe!)}::uuid[]) on conflict do nothing`;
        await db`insert into edges (src_kind, src_id, dst_kind, dst_id, kind, evidence, source_url, confidence)
          select 'person', x.pe, 'event', ${id}, 'attended', 'Submitted "' || x.name || '" to ' || ${title}, 'https://devpost.com/software/' || x.slug, 0.95
          from unnest(${rows.map((r) => r.pe!)}::uuid[], ${rows.map((r) => r.name)}::text[], ${rows.map((r) => r.slug)}::text[]) as x(pe, name, slug)
          on conflict (src_kind, src_id, dst_kind, dst_id, kind, source_url) do nothing`;
      }
      stats.people += handles.length;
    }
    stats.projects += cards.length;
    if (!gp.hasNext) break;
  }
  // Built with and links: one project page each, a few at a time.
  if (!process.argv.includes('--no-projects')) {
    const todo = pids.filter((p) => !p.has);
    await Promise.all(Array.from({ length: 4 }, async () => { for (let p = todo.pop(); p; p = todo.pop()) {
      const x = await cached(`https://devpost.com/software/${p.slug}`, parseProjectExtra); if (!x) continue;
      await db`update projects set built_with = ${x.builtWith}, links = ${db.json(x.links as never)} where id = ${p.id}`;
    } }));
  }
  await db`update events set post_count = post_count where id = ${id}`;
}
let done = 0;
const queue = [...list];
await Promise.all(Array.from({ length: 3 }, async () => { for (let u = queue.shift(); u; u = queue.shift()) {
  try { await one(u, urls.get(u)!); } catch (e) { console.error('failed', u, String(e).slice(0, 120)); stats.missing.push(u); }
  if (++done % 10 === 0) console.log(`  ${done}/${list.length}`, { ...stats, missing: stats.missing.length });
} }));
console.log('done', { ...stats, missing: stats.missing.length });
if (stats.missing.length) console.log('could not read:', stats.missing.slice(0, 30));
process.exit(0);
