import { sql } from './sql';

export const ATTRIBUTION = {
  overture: 'Places © Overture Maps Foundation (data from Meta, Microsoft, PinMeTo, Krick, RenderSEO, DAC), CDLA Permissive 2.0, release 2026-11-18.0',
  osm: '© OpenStreetMap contributors, ODbL (openstreetmap.org/copyright)',
} as const;

export const POI_GROUPS = ['company', 'coworking', 'school', 'food', 'venue', 'other'] as const;
/** Grid levels in degrees, chosen by zoom: far out 0.1, then 0.03, then 0.01; from zoom 15 individual places. */
export const LEVELS = [0.1, 0.03, 0.01] as const;
export const levelFor = (zoom: number): 0 | 1 | 2 | null => (zoom < 11 ? 0 : zoom < 13 ? 1 : zoom < 15 ? 2 : null);

export interface PoiCluster { lat: number; lng: number; n: number; byGroup: Record<string, number> }
export interface Poi { id: string; name: string; group: string; category: string | null; lat: number; lng: number; address: string | null; website: string | null; companyId: string | null; peopleCount: number; sponsor: boolean; confidence: number | null; source: string }
export type PoiResponse = { mode: 'clusters'; clusters: PoiCluster[]; attribution: typeof ATTRIBUTION } | { mode: 'points'; points: Poi[]; total: number; attribution: typeof ATTRIBUTION };

/** Rebuilds the cluster counts (run after every POI load). */
export async function rebuildPoiCells() {
  const db = sql();
  await db`delete from poi_cells`;
  for (const [level, size] of LEVELS.entries())
    await db`insert into poi_cells (level, cx, cy, grp, n, lat, lng)
      select ${level}::int, floor(lng / ${size}::float8)::int, floor(lat / ${size}::float8)::int, grp, count(*)::int, avg(lat), avg(lng) from places_poi where not hidden group by 1, 2, 3, 4`;
}

export async function listPois(o: { bbox?: string; zoom?: number; category?: string; limit?: number }): Promise<PoiResponse> {
  const bb = (o.bbox ?? '').split(',').map(Number);
  const box = bb.length === 4 && bb.every(Number.isFinite) ? { w: bb[0], s: bb[1], e: bb[2], n: bb[3] } : { w: -80, s: 43.4, e: -78.7, n: 44.3 };
  const groups = (o.category ?? '').split(',').map((c) => c.trim()).filter((c): c is (typeof POI_GROUPS)[number] => (POI_GROUPS as readonly string[]).includes(c));
  const db = sql();
  const level = levelFor(o.zoom ?? 16);
  if (level !== null) {
    const size = LEVELS[level];
    const rows = await db`select grp, cx, cy, n, lat, lng from poi_cells where level = ${level} and cy between ${Math.floor(box.s / size)} and ${Math.floor(box.n / size)} and cx between ${Math.floor(box.w / size)} and ${Math.floor(box.e / size)}
      and (cardinality(${groups}::text[]) = 0 or grp = any(${groups}::text[]))`;
    const cells = new Map<string, PoiCluster & { w: number }>();
    for (const r of rows) {
      const k = `${r.cx}:${r.cy}`; const c = cells.get(k) ?? { lat: 0, lng: 0, n: 0, byGroup: {}, w: 0 };
      c.lat += r.lat * r.n; c.lng += r.lng * r.n; c.n += r.n; c.w += r.n; c.byGroup[r.grp] = r.n; cells.set(k, c);
    }
    return { mode: 'clusters', clusters: [...cells.values()].map(({ w, ...c }) => ({ ...c, lat: c.lat / w, lng: c.lng / w })), attribution: ATTRIBUTION };
  }
  const limit = Math.min(Math.max(o.limit ?? 400, 1), 400);
  // Top rows by the spatial index first, then join the company data for just those rows.
  const rows = await db`with top as (
      select id, name, grp, category, lat, lng, address, website, company_id, confidence, source, rank_score from places_poi
      where not hidden and point(lng, lat) <@ box(point(${box.w}::float8, ${box.s}::float8), point(${box.e}::float8, ${box.n}::float8))
        and (cardinality(${groups}::text[]) = 0 or grp = any(${groups}::text[]))
      order by rank_score desc, confidence desc nulls last limit ${limit})
    select t.*, coalesce(c.employee_count, 0) as people, exists (select 1 from company_sponsors s where s.company_id = t.company_id) as sponsor
    from top t left join companies c on c.id = t.company_id order by t.rank_score desc, t.confidence desc nulls last`;
  return { mode: 'points', total: rows.length, attribution: ATTRIBUTION, points: rows.map((r) => ({ id: r.id, name: r.name, group: r.grp, category: r.category, lat: r.lat, lng: r.lng, address: r.address, website: r.website, companyId: r.company_id, peopleCount: r.people, sponsor: r.sponsor, confidence: r.confidence, source: r.source })) };
}
