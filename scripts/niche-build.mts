// Usage: tsx scripts/niche-build.mts [niche-key ...]   Computes niche_people / niche_meta for the 12 niches (or the keys given) so niche questions answer from a table.
import { NICHES, computeNicheGlobal, storeNiche, sql } from '../packages/core/src/index';
const only = process.argv.slice(2);
for (const n of NICHES) {
  if (only.length && !only.includes(n.key)) continue;
  const t = Date.now(); const g = await computeNicheGlobal(n); await storeNiche(n, g);
  console.log(n.key, `people ${g.people} gta ${g.gta} since ${g.sinceYear} projects ${g.projects.length}`, `${Date.now() - t} ms`);
}
await sql().end();
