import { dedupeFacts } from './facts';
import { sql } from './sql';
import { loadGraph, personOf } from './db';
import { knowsWhy, TIE_KINDS } from './graph';
import { ROLE_RANK, normCompany, type CompanyRole } from './companies';
import { employmentOf, rolePhrase } from './employment';
import type { DoorResponse, DoorRowOut } from './blocks';
import type { Graph, Person } from './types';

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
 * Routes into any company from a graph: the people you know (knowsWhy) and, for each person one hop out, the person you know who built
 * with them (a teammate edge), the strongest tie first. The home card's company door and the chat's company answer both use this.
 */
export function companyRoutes(g: Graph): { why: Map<string, string>; viaOf: Map<string, { via: string; evidence: string; url: string }> } {
  const why = knowsWhy(g);
  const viaOf = new Map<string, { via: string; evidence: string; url: string }>();
  const better = (k: string, prev: string) => tieStrength(why.get(k) ?? '') - tieStrength(why.get(prev) ?? '') || (g.people[prev]?.name ?? '').localeCompare(g.people[k]?.name ?? '');
  for (const e of g.edges) {
    if (e.kind !== 'teammate' || e.src.kind !== 'person' || e.dst.kind !== 'person') continue;
    for (const [k, o] of [[e.src.id, e.dst.id], [e.dst.id, e.src.id]] as const) {
      if (!why.has(k) || o === g.meId || why.has(o)) continue;
      const prev = viaOf.get(o);
      if (!prev || better(k, prev.via) > 0) viaOf.set(o, { via: k, evidence: e.evidence, url: e.sourceUrl });
    }
  }
  return { why, viaOf };
}

/** One row per (company, person) for people who work there NOW by their own stated job: the company door and the home card read this. */
export type CompanyRow = { id: string; name: string; person_id: string; title: string | null };
export async function currentCompanyRows(personIds: string[], now = Date.now()): Promise<CompanyRow[]> {
  if (!personIds.length) return [];
  const rows = await sql()`select c.id, c.name, cp.person_id, cp.title, cp.evidence from company_people cp join companies c on c.id = cp.company_id join people p on p.id = cp.person_id
    where cp.person_id = any(${personIds}::uuid[]) and not c.hidden and not p.hidden and p.confidence >= 0.6`;
  return rows.filter((r) => employmentOf(String(r.evidence ?? ''), r.title ?? null, String(r.name), now) === 'current')
    .map((r) => ({ id: r.id as string, name: r.name as string, person_id: r.person_id as string, title: (r.title as string | null) ?? null }));
}

/**
 * Door for a company, same shape as a place or event door. Known: people who work there and whom the asker knows (teammate first).
 * One hop: people who work there and are linked by a teammate edge to someone the asker knows (the via is that person).
 * Outside: everyone else who works there, recruiters and managers first. Employment comes only from the person's own stated company.
 */
export interface FormerRow { personId: string; name: string; status: 'past' | 'future'; text: string; sourceUrl: string }

/** The cited page for one company row: the row's own source; a bare "Headline:" row came from the page the person was found on. */
export const companySource = (rowUrl: string | null | undefined, evidence: string, personUrl: string | null | undefined): string =>
  rowUrl && /^https?:/.test(rowUrl) ? rowUrl : /^Headline:/i.test(evidence) && personUrl && /^https?:/.test(personUrl) ? personUrl : '';

export async function companyDoor(sessionId: string, companyId: string, now = Date.now()): Promise<(DoorResponse & { former: FormerRow[] }) | null> {
  const db = sql();
  const [co] = await db`select id, name from companies where id = ${companyId} and not hidden`;
  if (!co) return null;
  const g = await loadGraph(sessionId);
  // the same routes the home card's company door uses (companyRoutes)
  const { why, viaOf: graphVia } = companyRoutes(g);
  // cp_source: the page that states the job (people.source_url is only where the person was first found)
  const rows = await db`select cp.person_id, cp.title as cp_title, cp.role as cp_role, cp.evidence as cp_evidence, cp.source_url as cp_source, p.* from company_people cp join people p on p.id = cp.person_id where cp.company_id = ${companyId} and not p.hidden and p.confidence >= 0.6 and p.id <> ${g.meId || '00000000-0000-0000-0000-000000000000'}`;
  const persons = new Map<string, Person>();
  const stated = new Map<string, { text: string; url: string; role: CompanyRole }>();
  const former: FormerRow[] = [];
  const meName = g.people[g.meId]?.name.toLowerCase();
  const seenName = new Set<string>();
  for (const r of rows) {
    if (meName && String(r.name).toLowerCase() === meName) continue;
    const status = employmentOf(String(r.cp_evidence ?? ''), r.cp_title ?? null, String(co.name), now);
    const url = companySource(r.cp_source, String(r.cp_evidence ?? ''), r.source_url);
    const text = rolePhrase(r.cp_title ?? null, String(co.name), status);
    if (status !== 'current') { former.push({ personId: r.person_id, name: r.name, status, text, sourceUrl: url }); continue; }
    // one row per name: duplicate person rows for the same person are shown once (the one in your graph first)
    const key = String(r.name).toLowerCase();
    if (seenName.has(key) && !g.people[r.person_id]) continue;
    seenName.add(key);
    persons.set(r.person_id, g.people[r.person_id] ?? personOf(r));
    stated.set(r.person_id, { text, url, role: (r.cp_role ?? 'other') as CompanyRole });
  }
  const known: DoorRowOut[] = [], oneHop: DoorRowOut[] = [], outside: DoorRowOut[] = [];
  const knownIds = [...why.keys()];
  const unknownIds = [...persons.keys()].filter((id) => !why.has(id));
  const bridges = unknownIds.length && knownIds.length
    ? await db`select src_id, dst_id, evidence, source_url from edges where kind = 'teammate' and not hidden and ((src_id = any(${unknownIds}::uuid[]) and dst_id = any(${knownIds}::uuid[])) or (dst_id = any(${unknownIds}::uuid[]) and src_id = any(${knownIds}::uuid[])))`
    : [];
  const viaOf = new Map<string, { via: string; evidence: string; url: string }>();
  for (const [id, v] of graphVia) if (unknownIds.includes(id)) viaOf.set(id, v);
  for (const b of bridges) {
    const person = unknownIds.includes(b.src_id) ? b.src_id : b.dst_id, via = person === b.src_id ? b.dst_id : b.src_id;
    if (graphVia.has(person)) continue; // the graph's route (the card's) wins
    const prev = viaOf.get(person);
    if (!prev || tieStrength(why.get(via) ?? '') > tieStrength(why.get(prev.via) ?? '')) viaOf.set(person, { via, evidence: b.evidence, url: b.source_url });
  }
  for (const [id, p] of persons) {
    const s = stated.get(id)!;
    const mine = { text: s.text, sourceUrl: s.url };
    // the tie to you cites the page of that tie (a project, a repo, a post), the job its own page
    if (why.has(id)) known.push({ personId: id, via: null, person: p, viaPerson: null, evidence: [mine, { text: why.get(id)!, sourceUrl: tieSource(g, id) }], score: tieStrength(why.get(id)!) * 10 + 5 - ROLE_RANK[s.role] });
    else if (viaOf.has(id)) { const v = viaOf.get(id)!; const vp = g.people[v.via]; if (vp) oneHop.push({ personId: id, via: v.via, person: p, viaPerson: vp, evidence: [{ text: `${vp.name} and ${p.name}: ${v.evidence}`, sourceUrl: v.url }, mine], score: 10 + 5 - ROLE_RANK[s.role] }); else outside.push({ personId: id, via: null, person: p, viaPerson: null, evidence: [mine], score: 5 - ROLE_RANK[s.role] }); }
    else outside.push({ personId: id, via: null, person: p, viaPerson: null, evidence: [mine], score: 5 - ROLE_RANK[s.role] });
  }
  for (const r of [...known, ...oneHop, ...outside]) r.evidence = dedupeFacts(r.evidence);
  const by = (a: DoorRowOut, b: DoorRowOut) => b.score - a.score || a.person.name.localeCompare(b.person.name);
  // every current employee is shown (no cap): the counts in the lead and the card are the same numbers
  return { target: { kind: 'company', id: co.id }, known: known.sort(by), oneHop: oneHop.sort(by), outside: outside.sort(by), researching: false, former: former.sort((a, b) => a.name.localeCompare(b.name)) };
}

/** The source of the strongest direct edge between the owner and a person (their tie's own page). */
function tieSource(g: Graph, id: string): string {
  const rank = (k: string) => (k === 'teammate' ? 0 : TIE_KINDS.has(k) ? 1 : 2);
  const e = g.edges.filter((x) => (x.src.id === g.meId && x.dst.id === id) || (x.dst.id === g.meId && x.src.id === id)).sort((a, b) => rank(a.kind) - rank(b.kind))[0];
  return e?.sourceUrl && /^https?:/.test(e.sourceUrl) ? e.sourceUrl : '';
}
