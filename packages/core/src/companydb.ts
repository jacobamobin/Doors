import { dedupeFacts } from './facts';
import { sql } from './sql';
import { loadGraph, personOf } from './db';
import { knowsWhy } from './graph';
import { ROLE_RANK, normCompany, type CompanyRole } from './companies';
import type { DoorResponse, DoorRowOut } from './blocks';
import type { Person } from './types';

export interface CompanyPin {
  id: string; name: string; lat: number | null; lng: number | null; area: string | null; tags: string[]; peopleCount: number; knownCount: number;
  sponsorOf: string[]; url: string | null; logoUrl: string | null;
}

/** Companies for the map: only placed ones, those with linked people first. knownCount needs a session. */
export async function listCompanies(o: { bbox?: string; q?: string; limit?: number; sessionId?: string }): Promise<CompanyPin[]> {
  const bb = (o.bbox ?? '').split(',').map(Number);
  const box = bb.length === 4 && bb.every(Number.isFinite) ? { w: bb[0], s: bb[1], e: bb[2], n: bb[3] } : { w: -180, s: -90, e: 180, n: 90 };
  const q = (o.q ?? '').trim().toLowerCase().slice(0, 60);
  const limit = Math.min(Math.max(o.limit ?? 400, 1), 1000);
  const db = sql();
  const rows = await db`select c.id, c.name, c.lat, c.lng, c.area, c.tags, c.employee_count, c.url, c.logo_url,
      coalesce((select array_agg(distinct e.name) from company_sponsors s join events e on e.id = s.event_id where s.company_id = c.id), '{}') as sponsor_of
    from companies c where not c.hidden and c.lat is not null
      and c.lat between ${box.s}::float8 and ${box.n}::float8 and c.lng between ${box.w}::float8 and ${box.e}::float8
      and (${q}::text = '' or c.norm_name like ${'%' + normCompany(q) + '%'} or lower(c.name) like ${'%' + q + '%'})
    order by c.employee_count desc, (select count(*) from company_sponsors s where s.company_id = c.id) desc, c.name limit ${limit}`;
  let knownBy = new Map<string, number>();
  if (o.sessionId && rows.length) {
    const g = await loadGraph(o.sessionId).catch(() => null);
    if (g) {
      const known = [...knowsWhy(g).keys()];
      if (known.length) {
        const k = await db`select company_id, count(*)::int n from company_people where company_id = any(${rows.map((r) => r.id)}::uuid[]) and person_id = any(${known}::uuid[]) group by company_id`;
        knownBy = new Map(k.map((r) => [r.company_id as string, r.n as number]));
      }
    }
  }
  return rows.map((r) => ({ id: r.id, name: r.name, lat: r.lat, lng: r.lng, area: r.area, tags: r.tags ?? [], peopleCount: r.employee_count, knownCount: knownBy.get(r.id) ?? 0, sponsorOf: r.sponsor_of ?? [], url: r.url, logoUrl: r.logo_url }));
}

export async function companyById(id: string): Promise<(CompanyPin & { address: string | null }) | null> {
  const [r] = await sql()`select c.*, coalesce((select array_agg(distinct e.name) from company_sponsors s join events e on e.id = s.event_id where s.company_id = c.id), '{}') as sponsor_of from companies c where c.id = ${id} and not c.hidden`;
  return r ? { id: r.id, name: r.name, lat: r.lat, lng: r.lng, area: r.area, tags: r.tags ?? [], peopleCount: r.employee_count, knownCount: 0, sponsorOf: r.sponsor_of ?? [], url: r.url, logoUrl: r.logo_url, address: r.address } : null;
}

/** A company by (normalised) name, for "get me hired at X". Prefers the one with linked people and a place. */
export async function findCompany(name: string): Promise<{ id: string; name: string } | null> {
  const k = normCompany(name);
  if (!k) return null;
  const [r] = await sql()`select id, name from companies where not hidden and (norm_name = ${k} or norm_name like ${k + ' %'} or norm_name like ${'% ' + k}) order by (norm_name = ${k}) desc, employee_count desc, (lat is not null) desc limit 1`;
  return r ? { id: r.id as string, name: r.name as string } : null;
}

export const tieStrength = (why: string) => (/^Built\b/.test(why) ? 3 : /^Both at|Registered|confirm/i.test(why) ? 2 : 1);

/**
 * Door for a company, same shape as a place or event door. Known: people who work there and whom the asker knows (teammate first).
 * One hop: people who work there and are linked by a teammate edge to someone the asker knows (the via is that person).
 * Outside: everyone else who works there, recruiters and managers first. Employment comes only from the person's own stated company.
 */
export async function companyDoor(sessionId: string, companyId: string): Promise<DoorResponse | null> {
  const db = sql();
  const [co] = await db`select id, name from companies where id = ${companyId} and not hidden`;
  if (!co) return null;
  const g = await loadGraph(sessionId);
  const why = knowsWhy(g);
  const rows = await db`select cp.person_id, cp.title, cp.role, cp.evidence, cp.source_url, p.* from company_people cp join people p on p.id = cp.person_id where cp.company_id = ${companyId} and not p.hidden and p.id <> ${g.meId || '00000000-0000-0000-0000-000000000000'}`;
  const persons = new Map<string, Person>();
  const stated = new Map<string, { text: string; url: string; role: CompanyRole }>();
  for (const r of rows) { persons.set(r.person_id, g.people[r.person_id] ?? personOf(r)); stated.set(r.person_id, { text: r.evidence, url: r.source_url ?? '', role: (r.role ?? 'other') as CompanyRole }); }
  const known: DoorRowOut[] = [], oneHop: DoorRowOut[] = [], outside: DoorRowOut[] = [];
  const knownIds = [...why.keys()];
  const unknownIds = [...persons.keys()].filter((id) => !why.has(id));
  const bridges = unknownIds.length && knownIds.length
    ? await db`select src_id, dst_id, evidence, source_url from edges where kind = 'teammate' and not hidden and ((src_id = any(${unknownIds}::uuid[]) and dst_id = any(${knownIds}::uuid[])) or (dst_id = any(${unknownIds}::uuid[]) and src_id = any(${knownIds}::uuid[])))`
    : [];
  const viaOf = new Map<string, { via: string; evidence: string; url: string }>();
  for (const b of bridges) {
    const person = unknownIds.includes(b.src_id) ? b.src_id : b.dst_id, via = person === b.src_id ? b.dst_id : b.src_id;
    const prev = viaOf.get(person);
    if (!prev || tieStrength(why.get(via) ?? '') > tieStrength(why.get(prev.via) ?? '')) viaOf.set(person, { via, evidence: b.evidence, url: b.source_url });
  }
  for (const [id, p] of persons) {
    const s = stated.get(id)!;
    const mine = { text: s.text, sourceUrl: s.url };
    if (why.has(id)) known.push({ personId: id, via: null, person: p, viaPerson: null, evidence: [{ text: why.get(id)!, sourceUrl: s.url }, mine], score: tieStrength(why.get(id)!) * 10 + 5 - ROLE_RANK[s.role] });
    else if (viaOf.has(id)) { const v = viaOf.get(id)!; const vp = g.people[v.via]; if (vp) oneHop.push({ personId: id, via: v.via, person: p, viaPerson: vp, evidence: [{ text: `${vp.name} and ${p.name}: ${v.evidence}`, sourceUrl: v.url }, mine], score: 10 + 5 - ROLE_RANK[s.role] }); else outside.push({ personId: id, via: null, person: p, viaPerson: null, evidence: [mine], score: 5 - ROLE_RANK[s.role] }); }
    else outside.push({ personId: id, via: null, person: p, viaPerson: null, evidence: [mine], score: 5 - ROLE_RANK[s.role] });
  }
  for (const r of [...known, ...oneHop, ...outside]) r.evidence = dedupeFacts(r.evidence);
  const by = (a: DoorRowOut, b: DoorRowOut) => b.score - a.score || a.person.name.localeCompare(b.person.name);
  return { target: { kind: 'company', id: co.id }, known: known.sort(by), oneHop: oneHop.sort(by), outside: outside.sort(by).slice(0, 25), researching: false };
}
