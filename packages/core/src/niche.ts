import { sql } from './sql';
import { loadGraph, personOf } from './db';
import { knowsWhy } from './graph';
import { tieStrength } from './companydb';
import type { DoorResponse, DoorRowOut } from './blocks';
import type { Graph } from './types';

/** A niche: a label and the words that put a project or a person in it. A term ending in `$` must match as a whole word (ROS, CV, AR). */
export interface Niche { key: string; label: string; terms: string[] }

export const NICHES: Niche[] = [
  { key: 'robotics', label: 'robotics', terms: ['robot', 'ros$', 'arduino', 'drone', 'embedded system', 'raspberry pi', 'microcontroller', 'actuator', 'servo', 'lidar', 'esp32', 'quadcopter'] },
  { key: 'computer-vision', label: 'computer vision', terms: ['computer vision', 'cv$', 'opencv', 'yolo', 'image recognition', 'object detection', 'image classification', 'face recognition', 'pose estimation', 'mediapipe'] },
  { key: 'ai-agents', label: 'AI agents', terms: ['ai agent', 'agentic', 'multi-agent', 'autonomous agent', 'langchain', 'langgraph', 'mcp$', 'model context protocol', 'tool use', 'autogen', 'crewai', 'agents$'] },
  { key: 'fintech', label: 'fintech', terms: ['fintech', 'payments$', 'banking', 'trading', 'stripe', 'plaid', 'personal finance', 'stock market', 'credit score', 'neobank'] },
  { key: 'healthtech', label: 'healthtech', terms: ['healthtech', 'healthcare', 'medical', 'patient', 'clinic', 'hospital', 'mental health', 'diagnos', 'biotech'] },
  { key: 'climate', label: 'climate', terms: ['climate', 'carbon', 'sustainab', 'renewable', 'solar', 'recycl', 'emissions', 'wildfire', 'clean energy', 'cleantech'] },
  { key: 'web3', label: 'web3', terms: ['web3', 'blockchain', 'ethereum', 'solidity', 'solana', 'smart contract', 'nft$', 'defi$', 'crypto$', 'dao$'] },
  { key: 'game-dev', label: 'game dev', terms: ['game', 'unity$', 'unreal', 'godot', 'gamedev', 'pygame', 'phaser', 'roblox', 'minecraft'] },
  { key: 'ar-vr', label: 'AR/VR', terms: ['ar$', 'vr$', 'xr$', 'augmented reality', 'virtual reality', 'mixed reality', 'oculus', 'hololens', 'webxr', 'metaverse'] },
  { key: 'security', label: 'security', terms: ['security', 'cybersecurity', 'encrypt', 'vulnerab', 'phishing', 'malware', 'pentest', 'ctf$'] },
  { key: 'data-ml', label: 'data and ML', terms: ['machine learning', 'ml$', 'data science', 'deep learning', 'neural net', 'pytorch', 'tensorflow', 'scikit', 'llm$', 'nlp$'] },
  { key: 'design', label: 'design', terms: ['figma', 'ux$', 'ui/ux', 'user experience', 'design system', 'accessibility'] },
];

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const STOP = new Set(['the', 'a', 'an', 'in', 'on', 'of', 'to', 'for', 'and', 'or', 'toronto', 'people', 'person', 'projects', 'project', 'stuff', 'things', 'some', 'anyone', 'anybody', 'someone', 'folks', 'gta', 'ontario']);

const cleanTopic = (t: string) => t.toLowerCase().replace(/\b(?:in|around|near|at|from)\s+(?:toronto|the gta|the city|waterloo|ontario)\b.*$/i, '').replace(/\b(?:that|who|i could|i can|i should)\b.*$/, '').replace(/[?.!,]+$/g, '').replace(/^(?:the\s+|a\s+|an\s+)/, '').trim();

/** Resolve a topic phrase to a niche: a known niche (by key, label or any of its terms) or a plain token match on the phrase's words. */
export function nicheFor(topic: string): Niche | null {
  const t = cleanTopic(topic);
  if (!t) return null;
  const aliases: [RegExp, string][] = [[/\b(?:cv|computer vision|vision)\b/, 'computer-vision'], [/\bai agents?|agentic|\bagents?\b/, 'ai-agents'], [/\brobot/, 'robotics'], [/\bfin ?tech|finance|payments?\b/, 'fintech'], [/\bhealth|medical|med ?tech/, 'healthtech'], [/\bclimate|sustainab|clean ?tech/, 'climate'], [/\bweb ?3|blockchain|crypto/, 'web3'], [/\bgame/, 'game-dev'], [/\b(?:ar|vr|xr)\b|augmented|virtual reality|mixed reality/, 'ar-vr'], [/\bsecurity|cyber/, 'security'], [/\bml\b|machine learning|data science|\bdata\b|deep learning/, 'data-ml'], [/\bdesign|\bux\b/, 'design']];
  for (const [re, key] of aliases) if (re.test(t)) return NICHES.find((n) => n.key === key) ?? null;
  const words = t.split(/[^a-z0-9+#]+/).filter((w) => w.length > 2 && !STOP.has(w));
  if (!words.length) return null;
  return { key: words.join('-'), label: words.join(' '), terms: words };
}

/** The same match in JavaScript, for filtering already-loaded event lists. */
export function nicheJsRegex(n: Niche): RegExp {
  return new RegExp('\\b(?:' + n.terms.map((t) => (t.endsWith('$') ? `${esc(t.slice(0, -1))}\\b` : esc(t))).join('|') + ')', 'i');
}

/**
 * Upcoming events worth listing for a niche: the niche must be in the title as a whole word (a term
 * may take an "s" or "ics"), and the event must be a tech event type (a hackathon, meetup, workshop
 * and the like), so a talk that only mentions robots in passing is left out.
 */
export function nicheEventMatch(n: Niche, e: { name: string; hackathon?: boolean }): boolean {
  const word = new RegExp('\\b(?:' + n.terms.map((t) => (t.endsWith('$') ? esc(t.slice(0, -1)) : esc(t))).join('|') + ')(?:s|ics)?\\b', 'i');
  const techType = !!e.hackathon || /\b(?:hack\w*|meet-?ups?|workshops?|build(?:athon|ers?| night| club)|demo day|dev(?:eloper)? day|tech talks?|conference|summit|bootcamp|office hours|study jam|gdg|code (?:club|night))\b/i.test(e.name);
  return techType && word.test(e.name);
}

/** Postgres regex (case-insensitive) for a niche's terms. */
export function nicheRegex(n: Niche): string {
  return '\\m(?:' + n.terms.map((t) => t.toLowerCase()).map((t) => (t.endsWith('$') ? `${esc(t.slice(0, -1))}\\M` : esc(t))).join('|') + ')';
}

const Q_PATTERNS: RegExp[] = [
  /\bwho(?:\s+in\s+(?:toronto|the gta|the city))?\s+(?:builds?|is building|are building|works? on|is working on|are working on|is into|are into|hacks? on|makes?)\s+(.+)/i,
  /\bwho\s+should\s+i\s+meet\b.*?\b(?:who(?:'s| is| are)?\s+(?:into|building|working on)|(?:in|for|about|doing)|into)\s+(.+)/i,
  /\b(?:find|show|get)\s+me\s+(.+?)\s+(?:people|folks|builders|hackers|founders|engineers|devs|developers)\b/i,
  /^\s*(.+?)\s+(?:people|builders|hackers|folks)\s+in\s+(?:toronto|the gta)\b/i,
  /\bwho\s+is\s+building\s+(.+)/i,
];

/** The niche a question asks about, or null when it is not a niche question. */
export function nicheQuestion(text: string): Niche | null {
  if (/\bwho\s+have\s+i\b|\bhired\b|\bget me into\b|\bintroduc|\bteam\b|\bconnect\b|\bwho can get me\b/i.test(text)) return null;
  for (const re of Q_PATTERNS) { const m = re.exec(text); if (m) { const n = nicheFor(m[1]); if (n) return n; } }
  return null;
}

// ---------------------------------------------------------------- ranking

export interface NicheEvidence { project: string; event: string; year: number | null; win: boolean; gta: boolean; url: string | null }
export interface NichePerson { personId: string; score: number; projects: number; wins: number; headlineHit: boolean; gta: boolean; latestYear: number | null; evidence: NicheEvidence[]; stated: string | null }

/** Score from evidence: each matching project, wins count extra, a stated headline or title in the niche, recency, and the GTA first. */
export function scoreNiche(p: Omit<NichePerson, 'score'>, thisYear = new Date().getFullYear()): number {
  const recency = p.latestYear ? Math.max(0, 3 - (thisYear - p.latestYear)) : 0;
  return p.projects * 10 + p.wins * 15 + (p.headlineHit ? 12 : 0) + recency * 2 + (p.gta ? 20 : 0);
}


export interface NicheResult {
  niche: Niche; door: DoorResponse; projects: { title: string; subtitle: string | null; url: string | null }[];
  counts: { people: number; gta: number; sinceYear: number | null; oneHop: number; known: number }; events: { id: string; name: string }[];
}

interface Global { ranked: NichePerson[]; projects: NicheResult['projects']; people: number; gta: number; sinceYear: number | null; events: { id: string; name: string }[]; at: number }
const CACHE = new Map<string, Global>();
const TTL_MS = 10 * 60_000;

/** A real GTA venue: the stated venue address (or, with none, the venue label) names a GTA city. Coordinates alone are not trusted: some out-of-town hackathons carry Toronto coordinates. */
export const GTA_CITY_RE = '\\m(toronto|north york|east york|scarborough|etobicoke|mississauga|brampton|markham|vaughan|richmond hill|oakville|burlington|pickering|ajax|whitby|oshawa|milton|newmarket|aurora|thornhill|woodbridge)\\M|\\m(m[1-9][a-z]) ?\\d[a-z]\\d';

/** Compute who has evidence in a niche from the stored projects, people and events (about a second; see niche-build.mts for the stored copy). */
export async function computeNicheGlobal(niche: Niche): Promise<Global> {
  const db = sql();
  const re = nicheRegex(niche);
  const [projRows, headRows] = await Promise.all([
    db`with m as (select p.id, p.name, p.url, p.winner, p.event_id from projects p where projects_text(p.name, p.tagline, p.built_with) ~ ${re})
      select m.id, m.name, m.url, m.winner, e.name event_name, e.starts_at, pm.person_id,
        (e.lat is not null and e.lng is not null and lower(coalesce(nullif(e.event_details->'venue'->>'address', ''), e.place_name, e.event_details->'venue'->>'label', '')) ~ ${GTA_CITY_RE}) as gta
      from m join events e on e.id = m.event_id and e.merged_into is null join project_members pm on pm.project_id = m.id join people pe on pe.id = pm.person_id and not pe.hidden`,
    db`select id, headline, job_title, company from people where not hidden and lower(coalesce(headline, '') || ' ' || coalesce(job_title, '')) ~ ${re} limit 1500`,
  ]);
  const by = new Map<string, Omit<NichePerson, 'score'>>();
  const get = (id: string) => by.get(id) ?? by.set(id, { personId: id, projects: 0, wins: 0, headlineHit: false, gta: false, latestYear: null, evidence: [], stated: null }).get(id)!;
  const proj = new Map<string, { title: string; subtitle: string | null; url: string | null; s: number }>();
  for (const r of projRows) {
    const year = r.starts_at ? new Date(r.starts_at).getFullYear() : null, gta = !!r.gta, win = !!r.winner;
    // Only projects at a real GTA venue count toward a person's Toronto evidence and the top-projects list.
    if (gta && !proj.has(r.id)) proj.set(r.id, { title: r.name, subtitle: `${r.event_name}${year ? `, ${year}` : ''}${win ? ', winner' : ''}`, url: r.url, s: (win ? 15 : 0) + ((year ?? 2000) - 2000) });
    if (!gta) continue;
    const p = get(r.person_id); p.projects++; if (win) p.wins++; p.gta = true; if (year && (!p.latestYear || year > p.latestYear)) p.latestYear = year;
    p.evidence.push({ project: r.name, event: r.event_name, year, win, gta, url: r.url });
  }
  for (const r of headRows) { const p = get(r.id); p.headlineHit = true; p.stated = [r.headline, r.job_title && r.company ? `${r.job_title} at ${r.company}` : r.job_title].filter(Boolean)[0] ?? null; }
  const all = [...by.values()].map((p) => ({ ...p, score: scoreNiche(p) })).sort((a, b) => Number(b.gta) - Number(a.gta) || b.score - a.score);
  const years = all.flatMap((p) => p.evidence.map((e) => e.year).filter((y): y is number => !!y));
  return {
    ranked: all.map((p) => ({ ...p, evidence: [...p.evidence].sort((a, b) => Number(b.win) - Number(a.win) || (b.year ?? 0) - (a.year ?? 0)).slice(0, 3) })),
    projects: [...proj.values()].sort((a, b) => b.s - a.s).slice(0, 8).map(({ s, ...x }) => x),
    people: all.length, gta: all.filter((p) => p.gta).length, sinceYear: years.length ? Math.min(...years) : null,
    events: [], at: Date.now(),
  };
}

/** Write one niche's computed result to niche_people / niche_meta (replacing the old rows for that niche). */
export async function storeNiche(niche: Niche, g: Global) {
  const db = sql();
  await db`delete from niche_people where niche = ${niche.key}`;
  for (let i = 0; i < g.ranked.length; i += 500) {
    const b = g.ranked.slice(i, i + 500);
    await db`insert into niche_people (niche, person_id, score, projects, wins, headline_hit, gta, latest_year, stated, evidence)
      select ${niche.key}::text, t.p, t.sc, t.pr, t.w, t.h::boolean, t.g::boolean, t.y, t.st, t.ev::jsonb from unnest(${b.map((p) => p.personId)}::uuid[], ${b.map((p) => p.score)}::int[], ${b.map((p) => p.projects)}::int[], ${b.map((p) => p.wins)}::int[], ${b.map((p) => String(p.headlineHit))}::text[], ${b.map((p) => String(p.gta))}::text[], ${b.map((p) => p.latestYear)}::int[], ${b.map((p) => p.stated)}::text[], ${b.map((p) => JSON.stringify(p.evidence))}::text[]) as t(p, sc, pr, w, h, g, y, st, ev)`;
  }
  await db`insert into niche_meta (niche, people, gta_people, since_year, projects, computed_at) values (${niche.key}, ${g.people}, ${g.gta}, ${g.sinceYear}, ${JSON.stringify(g.projects)}::jsonb, now())
    on conflict (niche) do update set people = excluded.people, gta_people = excluded.gta_people, since_year = excluded.since_year, projects = excluded.projects, computed_at = now()`;
}

const asJson = <T,>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;

async function loadStored(niche: Niche): Promise<Global | null> {
  const db = sql();
  const [meta] = await db`select people, gta_people, since_year, projects from niche_meta where niche = ${niche.key}`;
  if (!meta) return null;
  const rows = await db`select person_id, score, projects, wins, headline_hit, gta, latest_year, stated from niche_people where niche = ${niche.key} order by gta desc, score desc`;
  return {
    ranked: rows.map((r) => ({ personId: r.person_id, score: r.score, projects: r.projects, wins: r.wins, headlineHit: r.headline_hit, gta: r.gta, latestYear: r.latest_year, stated: r.stated, evidence: [] })),
    projects: asJson(meta.projects), people: meta.people, gta: meta.gta_people, sinceYear: meta.since_year, events: [], at: Date.now(),
  };
}

/** Session-independent part: who has evidence in the niche, ranked. From the stored table when built (fast), else computed live; cached ten minutes. */
async function nicheGlobal(niche: Niche): Promise<Global> {
  const hit = CACHE.get(niche.key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit;
  const g = (await loadStored(niche).catch(() => null)) ?? (await computeNicheGlobal(niche));
  CACHE.set(niche.key, g);
  return g;
}

let warmed = false;
/** Fill the cache for the common niches in the background, one at a time, after the first niche question. */
function warmOthers(skip: string) {
  if (warmed) return; warmed = true;
  void (async () => { for (const n of NICHES) { if (n.key === skip) continue; await new Promise((r) => setTimeout(r, 5000)); await nicheGlobal(n).catch(() => null); } })();
}

export async function nicheSearch(sessionId: string, niche: Niche, graph?: Graph): Promise<NicheResult> {
  const db = sql();
  const [glob, g] = await Promise.all([nicheGlobal(niche), graph ? Promise.resolve(graph) : loadGraph(sessionId)]);
  warmOthers(niche.key);
  const ranked = glob.ranked.filter((p) => p.personId !== g.meId);
  const why = knowsWhy(g);
  const knownIds = [...why.keys()];
  const unknown = ranked.filter((p) => !why.has(p.personId)).map((p) => p.personId);
  const bridges = unknown.length && knownIds.length ? await db`select src_id, dst_id, evidence, source_url from edges where kind = 'teammate' and not hidden and ((src_id = any(${unknown}::uuid[]) and dst_id = any(${knownIds}::uuid[])) or (dst_id = any(${unknown}::uuid[]) and src_id = any(${knownIds}::uuid[])))` : [];
  const unk = new Set(unknown);
  const viaOf = new Map<string, { via: string; evidence: string; url: string }>();
  for (const b of bridges) {
    const person = unk.has(b.src_id) ? b.src_id : b.dst_id, via = person === b.src_id ? b.dst_id : b.src_id; const prev = viaOf.get(person);
    if (!prev || tieStrength(why.get(via) ?? '') > tieStrength(why.get(prev.via) ?? '')) viaOf.set(person, { via, evidence: b.evidence, url: b.source_url });
  }
  const kP = ranked.filter((p) => why.has(p.personId)), oP = ranked.filter((p) => !why.has(p.personId) && viaOf.has(p.personId) && g.people[viaOf.get(p.personId)!.via]);
  const xP = ranked.filter((p) => !why.has(p.personId) && !oP.includes(p));
  const pick = [...kP.slice(0, 8), ...oP.slice(0, 8), ...xP.slice(0, 8)];
  // Stored rows are light; the few evidence lines needed come for just the people shown.
  const needEv = pick.filter((p) => !p.evidence.length && p.projects > 0);
  if (needEv.length) for (const r of await db`select person_id, evidence from niche_people where niche = ${niche.key} and person_id = any(${needEv.map((p) => p.personId)}::uuid[])`) { const p = pick.find((x) => x.personId === r.person_id); if (p) p.evidence = asJson(r.evidence); }
  const prows = pick.length ? await db`select * from people where id = any(${pick.map((p) => p.personId)}::uuid[])` : [];
  const persons = new Map(prows.map((r) => [r.id as string, g.people[r.id as string] ?? personOf(r)]));
  const evText = (p: NichePerson) => { const e = p.evidence[0]; return e ? { text: `${e.project} at ${e.event}${e.year ? `, ${e.year}` : ''}${e.win ? ' (winner)' : ''}${p.projects > 1 ? `, and ${p.projects - 1} more ${niche.label} project${p.projects > 2 ? 's' : ''}` : ''}`, sourceUrl: e.url ?? '' } : { text: p.stated ?? `Stated ${niche.label} on their profile`, sourceUrl: '' }; };
  const rowsK: DoorRowOut[] = [], rowsO: DoorRowOut[] = [], rowsX: DoorRowOut[] = [];
  for (const p of kP.slice(0, 8)) { const person = persons.get(p.personId); if (person) rowsK.push({ personId: p.personId, via: null, person, viaPerson: null, evidence: [{ text: why.get(p.personId)!, sourceUrl: '' }, evText(p)], score: p.score + tieStrength(why.get(p.personId)!) * 10 }); }
  for (const p of oP.slice(0, 8)) { const person = persons.get(p.personId), v = viaOf.get(p.personId)!; if (person) rowsO.push({ personId: p.personId, via: v.via, person, viaPerson: g.people[v.via], evidence: [{ text: `${g.people[v.via].name} and ${person.name}: ${v.evidence}`, sourceUrl: v.url }, evText(p)], score: p.score }); }
  for (const p of xP.slice(0, 8)) { const person = persons.get(p.personId); if (person) rowsX.push({ personId: p.personId, via: null, person, viaPerson: null, evidence: [evText(p)], score: p.score }); }
  const door: DoorResponse = { target: { kind: 'niche', id: niche.key }, known: rowsK, oneHop: rowsO, outside: rowsX, researching: false };
  return {
    niche, door, projects: glob.projects,
    counts: { people: glob.people, gta: glob.gta, sinceYear: glob.sinceYear, oneHop: oP.length, known: kP.length },
    events: glob.events,
  };
}

/** The one lead sentence with real numbers. Counts only people with a project at a real GTA venue. */
export function nicheLead(r: NicheResult): string {
  const { counts: c, niche } = r;
  if (!c.gta && !c.people) return `I have no one with stored ${niche.label} projects or a ${niche.label} title yet.`;
  if (!c.gta) return `No ${niche.label} projects at GTA hackathons are stored yet; ${c.people} ${c.people === 1 ? 'person has' : 'people have'} a ${niche.label} title.`;
  return `${c.gta} ${c.gta === 1 ? 'person has' : 'people have'} built ${niche.label} projects at GTA hackathons${c.sinceYear ? ` since ${c.sinceYear}` : ''}; ${c.known} you know, ${c.oneHop} ${c.oneHop === 1 ? 'is' : 'are'} one hop from you.`;
}
