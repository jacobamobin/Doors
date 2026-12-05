// Usage: tsx scripts/companies-ingest.mts [--only=osm|profiles|sponsors|geocode|links]
// Builds the companies layer from public data only, in this order:
//  osm       OpenStreetMap offices in the GTA (Overpass, one request): real office coordinates.
//  profiles  companies named on people's own profiles (people.company) and the link person -> company from their own stated title.
//  sponsors  hackathon sponsors (events.event_details) and the events they sponsored.
//  geocode   companies from profiles/sponsors without a place: match an OSM office by normalised name, else Nominatim "<company> Toronto"
//            (1 request per second, GTA box only, name must match); otherwise left unplaced and off the map.
//  links     person -> company links and employee counts. Exact normalised company match, evidence = the person's stated text.
import { normCompany, NOT_A_COMPANY, nameMatches, roleFromTitle, domainOf, areaOf, rebuildPoiCells, sql } from '../packages/core/src/index';
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const run = (s: string) => !only || only === s;
const db = sql();
const BBOX = { s: 43.4, w: -80.0, n: 44.3, e: -78.7 };
const UA = 'RoomsBot/0.1 (hackathon project; public data only)';
const counts: Record<string, number> = {};
const bump = (k: string, n = 1) => { counts[k] = (counts[k] ?? 0) + n; };

if (run('osm')) {
  // OSM offices are a second source: skipped when an Overture place with the same normalised name is within ~150 m (merged by name + proximity).
  const q = `[out:json][timeout:180];(nwr["office"~"^(company|it|software|financial|insurance|research|coworking|consulting|advertising|telecommunication|engineer|lawyer|architect)$"]["name"](${BBOX.s},${BBOX.w},${BBOX.n},${BBOX.e}););out center tags;`;
  const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) });
  if (!r.ok) throw new Error(`overpass ${r.status}`);
  const els = ((await r.json()) as { elements: { type: string; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number }; tags: Record<string, string> }[] }).elements;
  const existing = new Map<string, { lat: number; lng: number }[]>();
  for (const x of await db`select norm_name, lat, lng from places_poi where source = 'overture' and grp in ('company', 'coworking')`) (existing.get(x.norm_name) ?? existing.set(x.norm_name, []).get(x.norm_name)!).push({ lat: x.lat, lng: x.lng });
  const rows = els.flatMap((e) => {
    const lat = e.lat ?? e.center?.lat, lng = e.lon ?? e.center?.lon, t = e.tags; const norm = normCompany(t.name ?? '');
    if (lat == null || lng == null || !norm || NOT_A_COMPANY.test(t.name)) return [];
    if ((existing.get(norm) ?? []).some((c) => Math.abs(c.lat - lat) < 0.0015 && Math.abs(c.lng - lng) < 0.002)) { bump('osm_merged_into_overture'); return []; }
    return [{ id: `osm:${e.type}/${e.id}`, name: t.name, norm, cat: `office_${t.office}`, grp: /cowork/.test(t.office ?? '') ? 'coworking' : 'company', addr: [t['addr:housenumber'], t['addr:street'], t['addr:city']].filter(Boolean).join(' ') || null, lat, lng, site: t.website ?? null }];
  });
  bump('osm_found', els.length);
  for (let i = 0; i < rows.length; i += 500) {
    const b = rows.slice(i, i + 500);
    const ins = await db`insert into places_poi (id, name, norm_name, category, grp, address, area, lat, lng, website, domain, confidence, source)
      select * from unnest(${b.map((x) => x.id)}::text[], ${b.map((x) => x.name)}::text[], ${b.map((x) => x.norm)}::text[], ${b.map((x) => x.cat)}::text[], ${b.map((x) => x.grp)}::text[], ${b.map((x) => x.addr)}::text[], ${b.map((x) => areaOf(x.lat, x.lng))}::text[], ${b.map((x) => x.lat)}::float8[], ${b.map((x) => x.lng)}::float8[], ${b.map((x) => x.site)}::text[], ${b.map((x) => domainOf(x.site))}::text[], ${b.map(() => 0.7)}::real[], ${b.map(() => 'osm')}::text[])
      on conflict (id) do nothing returning id`;
    bump('osm_stored', ins.length);
  }
}

if (run('profiles')) {
  const ppl = await db`select distinct company from people where company is not null and company <> '' and not hidden`;
  const names = new Map<string, string>();
  for (const r of ppl) { const n = String(r.company).trim(); const k = normCompany(n); if (k && !NOT_A_COMPANY.test(n) && !names.has(k)) names.set(k, n); }
  const have = new Set((await db`select norm_name from companies`).map((r) => r.norm_name as string));
  const fresh = [...names].filter(([k]) => !have.has(k));
  for (const [k, n] of fresh) await db`insert into companies (name, norm_name, source, tags) values (${n}, ${k}, 'profile', ${['profile']}) on conflict do nothing`;
  bump('profile_companies', names.size); bump('profile_new_rows', fresh.length);
}

if (run('sponsors')) {
  const evs = await db`select id, event_details->'sponsors' as sp from events where merged_into is null and jsonb_typeof(event_details->'sponsors') = 'array'`;
  const have = new Map((await db`select norm_name, id from companies order by (lat is null) asc`).map((r) => [r.norm_name as string, r.id as string]));
  let links = 0, fresh = 0;
  for (const e of evs) for (const s of e.sp as { name?: string; tier?: string | null }[]) {
    const n = (s.name ?? '').trim(); const k = normCompany(n); if (!k || NOT_A_COMPANY.test(n)) continue;
    let id = have.get(k);
    if (!id) { const [r] = await db`insert into companies (name, norm_name, source, tags) values (${n}, ${k}, 'sponsor', ${['sponsor']}) on conflict do nothing returning id`; if (r) { id = r.id; have.set(k, id!); fresh++; } else id = (await db`select id from companies where norm_name = ${k} limit 1`)[0]?.id; }
    if (!id) continue;
    await db`insert into company_sponsors (company_id, event_id, tier) values (${id}, ${e.id}, ${s.tier ?? null}) on conflict do nothing`; links++;
  }
  bump('sponsor_links', links); bump('sponsor_new_rows', fresh);
}

if (run('geocode')) {
  // A profile or sponsor company: take the real office(s) from places_poi, preferring a website-domain match, else an exact normalised-name match
  // (all offices of one company are linked to one company id); else Nominatim "<company> Toronto" (1 req/s, GTA box, name must match); else unplaced.
  const todo = await db`select c.id, c.name, c.norm_name, c.domain from companies c where not c.hidden and c.source in ('profile', 'sponsor') and not exists (select 1 from places_poi p where p.company_id = c.id) order by c.employee_count desc`;
  for (const c of todo) {
    let pois = c.domain ? await db`select id from places_poi where domain = ${c.domain} and not hidden limit 20` : [];
    if (!pois.length) pois = await db`select id from places_poi where norm_name = ${c.norm_name} and grp in ('company', 'coworking', 'school', 'other') and not hidden order by confidence desc nulls last limit 6`;
    if (pois.length) {
      await db`update places_poi set company_id = ${c.id} where id = any(${pois.map((x) => x.id as string)}::text[])`;
      await db`update companies c set lat = p.lat, lng = p.lng, address = p.address, area = p.area, domain = coalesce(c.domain, p.domain), url = coalesce(c.url, p.website), tags = c.tags || ${[p.grp ?? 'company']}::text[] from (select lat, lng, address, area, domain, website, grp from places_poi where id = ${pois[0].id as string}) p where c.id = ${c.id}`;
      bump('geocoded_from_poi'); continue;
    }
    const u = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=3&bounded=1&viewbox=${BBOX.w},${BBOX.n},${BBOX.e},${BBOX.s}&q=${encodeURIComponent(c.name + ' Toronto')}`;
    const r = await fetch(u, { headers: { 'User-Agent': UA } }).catch(() => null);
    await new Promise((x) => setTimeout(x, 1100));
    if (!r?.ok) { bump('nominatim_failed'); continue; }
    const hits = (await r.json()) as { lat: string; lon: string; name?: string; display_name: string }[];
    const hit = hits.find((h) => nameMatches(c.name, h.name || h.display_name.split(',')[0]));
    if (!hit) { bump('unplaced'); continue; }
    const lat = Number(hit.lat), lng = Number(hit.lon);
    if (lat < BBOX.s || lat > BBOX.n || lng < BBOX.w || lng > BBOX.e) { bump('unplaced'); continue; }
    await db`update companies set lat = ${lat}, lng = ${lng}, address = ${hit.display_name.split(',').slice(0, 3).join(',').trim()}, area = ${areaOf(lat, lng)} where id = ${c.id}`; bump('geocoded_nominatim');
  }
}

if (run('links')) {
  const rows = await db`select p.id, p.company, p.job_title, p.linkedin, p.devpost, p.github from people p where p.company is not null and p.company <> '' and not p.hidden`;
  const co = new Map<string, string>();
  for (const r of await db`select id, norm_name, lat from companies order by (lat is null) asc`) if (!co.has(r.norm_name as string)) co.set(r.norm_name as string, r.id as string);
  let n = 0;
  for (const p of rows) {
    const id = co.get(normCompany(String(p.company))); if (!id || NOT_A_COMPANY.test(String(p.company))) continue;
    const evidence = p.job_title ? `${p.job_title} at ${p.company}` : `Works at ${p.company}`;
    const url = p.linkedin ? (String(p.linkedin).startsWith('http') ? p.linkedin : `https://www.linkedin.com/in/${p.linkedin}`) : p.github ? `https://github.com/${p.github}` : p.devpost ? `https://devpost.com/${p.devpost}` : null;
    await db`insert into company_people (company_id, person_id, title, role, evidence, source_url) values (${id}, ${p.id}, ${p.job_title}, ${roleFromTitle(p.job_title)}, ${evidence}, ${url}) on conflict (company_id, person_id) do update set title = excluded.title, role = excluded.role, evidence = excluded.evidence, source_url = excluded.source_url`; n++;
  }
  await db`update companies c set employee_count = (select count(*) from company_people cp where cp.company_id = c.id)`;
  bump('person_links', n);
}
if (run('links')) {
  // Rank the map: pins of companies with linked people first, then sponsors, then by confidence.
  await db`update places_poi p set rank_score = coalesce((select 1000 + least(c.employee_count, 500) from companies c where c.id = p.company_id and c.employee_count > 0), (select 500 from company_sponsors s where s.company_id = p.company_id limit 1), 0) + (coalesce(p.confidence, 0.5) * 100)::int`;
  await rebuildPoiCells(); bump('cells_rebuilt');
}
const [placed] = await db`select count(*) filter (where lat is not null)::int placed, count(*)::int total, count(*) filter (where employee_count > 0)::int with_people, count(*) filter (where employee_count > 0 and lat is not null)::int people_placed from companies where not hidden`;
console.log(JSON.stringify({ counts, ...placed }));
const bySource = await db`select source, count(*)::int n, count(*) filter (where lat is not null)::int placed from companies group by source`;
console.log(JSON.stringify(bySource));
process.exit(0);
