/**
 * Pre-warm the building area round Stan HQ so the demo never waits on Overpass.
 * Run: node --import ./src/dev/ts-resolve.mjs src/dev/prewarm-buildings.ts   (from apps/web)
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { fetchArea } from '../world/osm';
import { STAN_HQ, toLocal } from '../world/projection';

const area = await fetchArea(STAN_HQ, 1600);
// Open water in the inner harbour, between Queens Quay and the Toronto Islands.
const harbour = toLocal(STAN_HQ, { lat: 43.6372, lng: -79.372 });
const outer = toLocal(STAN_HQ, { lat: 43.6345, lng: -79.352 });
area.seeds = [[harbour.x, harbour.z], [outer.x, outer.z]];
mkdirSync('public/buildings', { recursive: true });
writeFileSync('public/buildings/stan-hq.json', JSON.stringify(area));
console.log(`buildings ${area.b.length}, water ${area.water.length}, shore ${area.shore.length}, parks ${area.parks.length}`);
