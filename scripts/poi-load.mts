// Usage: tsx scripts/poi-load.mts <ndjson>   Loads the Overture Maps places export (GTA box, confidence >= 0.6) into places_poi.
// Overture Maps Foundation places, release 2026-11-18.0, CDLA Permissive 2.0 (data from Meta, Microsoft, PinMeTo, Krick, RenderSEO, DAC). Batches of 1,000, scripts' throttle.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { domainOf, normCompany, poiGroup, areaOf, sql } from '../packages/core/src/index';
const db = sql();
type R = { id: string; name: string; category: string | null; top: string | null; confidence: number; website: string | null; address: string | null; locality: string | null; postcode: string | null; lng: number; lat: number };
let batch: R[] = [], total = 0; const groups: Record<string, number> = {};
async function flush() {
  if (!batch.length) return;
  const b = batch; batch = [];
  const g = b.map((r) => poiGroup(r.category, r.top));
  for (const x of g) groups[x] = (groups[x] ?? 0) + 1;
  await db`insert into places_poi (id, name, norm_name, category, grp, address, area, lat, lng, website, domain, confidence, source)
    select * from unnest(${b.map((r) => r.id)}::text[], ${b.map((r) => r.name)}::text[], ${b.map((r) => normCompany(r.name))}::text[], ${b.map((r) => r.category)}::text[], ${g}::text[],
      ${b.map((r) => [r.address, r.locality].filter(Boolean).join(', ') || null)}::text[], ${b.map((r) => areaOf(r.lat, r.lng))}::text[], ${b.map((r) => r.lat)}::float8[], ${b.map((r) => r.lng)}::float8[],
      ${b.map((r) => r.website)}::text[], ${b.map((r) => domainOf(r.website))}::text[], ${b.map((r) => r.confidence)}::real[], ${b.map(() => 'overture')}::text[])
    on conflict (id) do update set name = excluded.name, grp = excluded.grp, confidence = excluded.confidence, website = excluded.website, domain = excluded.domain`;
  total += b.length; if (total % 20000 < 1000) console.log('loaded', total);
}
for await (const line of createInterface({ input: createReadStream(process.argv[2]) })) {
  if (!line) continue;
  const r = JSON.parse(line) as R; if (!r.name || r.lat == null) continue;
  batch.push(r); if (batch.length >= 1000) await flush();
}
await flush();
console.log('done', total, groups);
process.exit(0);
