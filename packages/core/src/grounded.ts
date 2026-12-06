import { sql } from './sql';
import { sharedHistory } from './graph';
import { torontoDate } from './cityq';
import { frontier } from './llm';
import { personOf } from './db';
import { findCompany } from './companydb';
import type { Channel, Draft } from './draft';
import type { Graph, Person } from './types';

/**
 * Grounded drafts: research first, then write, then check.
 *
 * 1. research (DB reads, in parallel, each a visible step): who the recipient is (their own pages and stated roles), the topic the user
 *    named and the recipient's tie to it, the real shared history (events with their tense against today, direct mutual people, projects),
 *    and what the user actually asked for;
 * 2. one model call writes the message and the forwardable blurb from those facts only;
 * 3. checkDraft() verifies it in code (topic named, no company, event or project outside the facts, event tense, no claim of an opening
 *    without a source, no meta commentary). One retry with the problems fed back, then a plain code draft built from the same facts.
 */

// ---------------------------------------------------------------- the ask

export type AskKind = 'job' | 'intro' | 'team' | 'meet' | 'catchup' | 'question';
export interface DraftAsk { kind: AskKind; topic: string | null; event?: string | null }

const JOB_WORDS = /^(?:about\s+|for\s+|regarding\s+|re:?\s+)?(?:an?\s+|the\s+|any\s+)?(?:(?:open\s+)?(?:jobs?|roles?|positions?|internships?|openings?|opportunit(?:y|ies)|careers?|referrals?)|working|work|getting hired|hiring|getting a job|a job)\b(?:\s+(?:at|with|for|on|in))?\s+(.+)$/i;
const tidy = (s: string) => s.replace(/^\s*(?:about|regarding|re:?)\s+/i, '').replace(/^(?:the|a|an)\s+/i, '').replace(/[?.!]+$/, '').trim();

/** What the user asked for, from the words after "about" / "asking ..." in a draft request. Null phrase: a catch-up. */
export function parseAsk(phrase: string | null | undefined): DraftAsk {
  const p = (phrase ?? '').trim();
  if (!p) return { kind: 'catchup', topic: null };
  const job = JOB_WORDS.exec(p);
  if (job) return { kind: 'job', topic: tidy(job[1]) || null };
  const intro = /^(?:asking\s+(?:for\s+)?)?(?:an?\s+)?intro(?:duction)?\s+to\s+(.+)$/i.exec(p);
  if (intro) return { kind: 'intro', topic: tidy(intro[1]) };
  const team = /\bteam(?:ing)?\s+up\b(?:\s+(?:for|at)\s+(.+))?/i.exec(p);
  if (team) return { kind: 'team', topic: null, event: team[1] ? tidy(team[1]) : null };
  if (/^(?:catching up|a catch[- ]?up|saying hi|hello)$/i.test(p)) return { kind: 'catchup', topic: null };
  return { kind: 'question', topic: tidy(p) || null };
}

// ---------------------------------------------------------------- research

export interface Fact { id: string; kind: 'recipient' | 'topic' | 'shared' | 'about'; text: string; source: string | null }
export type When = 'past' | 'upcoming' | 'now' | 'undated';
export interface SharedEvent { name: string; startsAt: string | null; date: string | null; when: When; recipientHosted: boolean; senderHosted: boolean; senderRegistered: boolean; source: string }
export interface DraftResearch {
  /** YYYY-MM-DD, America/Toronto. */
  today: string;
  channel: Channel;
  me: { id: string; name: string; first: string };
  to: { id: string; name: string; first: string };
  /** For an intro: the person the sender wants to meet through the recipient. */
  about: { id: string; name: string; first: string } | null;
  ask: DraftAsk;
  /** The named topic (a company when one matches): its display name and the recipient's stated role there. */
  topic: { name: string; companyId: string | null; recipientRole: string | null; aboutRole: string | null } | null;
  facts: Fact[];
  events: SharedEvent[];
  projects: string[];
  mutual: string[];
  /** A stored page saying the topic company is hiring, else null (then the ask is phrased as a question). */
  jobSource: string | null;
  /** Proper names the draft may use (people, companies, events, projects, places from the facts). */
  names: string[];
}
export type ResearchStep = (s: { tool: string; label: string; nodes: { kind: 'person' | 'event'; id: string }[] }) => void;

const firstName = (n: string) => n.trim().split(/\s+/)[0] ?? n;
/** One readable line from markdown: links, images and emphasis removed. */
export function cleanLine(s: string): string {
  return s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[\[?([^\]]*)\]?\]\([^)]*\)/g, '$1').replace(/\[\[?([^\]]*)\]\]?/g, '$1').replace(/[*_`#>|]+/g, ' ').replace(/^\s*[-•]\s*/, '')
    .replace(/([a-z])([A-Z][a-z])/g, '$1 · $2').replace(/\s+/g, ' ').trim();
}
const linesWith = (md: string, re: RegExp, max: number): string[] => {
  const out: string[] = [];
  for (const raw of md.split(/\n+/)) {
    const l = cleanLine(raw);
    if (l.length < 12 || l.length > 320 || !re.test(l) || out.includes(l)) continue;
    out.push(l);
    if (out.length >= max) break;
  }
  return out;
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (s: string) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(s)}(?![\\p{L}\\p{N}])`, 'iu');

export function whenOf(startsAt: string | null, endsAt: string | null, now: number): When {
  const st = startsAt ? Date.parse(startsAt) : NaN;
  if (!Number.isFinite(st)) return 'undated';
  const end = endsAt ? Date.parse(endsAt) : st + 4 * 3600_000;
  if (now < st) return 'upcoming';
  return now <= end ? 'now' : 'past';
}
const shortDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-CA', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', year: 'numeric' }) : null);

export interface ResearchInput {
  g: Graph; to: Person; about?: Person | null; ask: DraftAsk; channel: Channel;
  /** The topic as a company already resolved by the caller (a company door), else it is looked up by name. */
  company?: { id: string; name: string } | null;
  step?: ResearchStep; now?: number;
}

export async function researchDraft(o: ResearchInput): Promise<DraftResearch> {
  const { g, to, ask } = o;
  const now = o.now ?? Date.now();
  const me = g.people[g.meId];
  const about = o.about && o.about.id !== to.id ? o.about : null;
  const toFirst = firstName(to.name);
  const step = o.step ?? (() => {});
  const facts: Fact[] = [];
  let n = 0;
  const add = (kind: Fact['kind'], text: string, source: string | null) => {
    const t = text.replace(/\s+/g, ' ').trim();
    const quote = t.match(/"([^"]{8,})"/)?.[1]?.toLowerCase();
    if (t && !facts.some((f) => f.text.toLowerCase() === t.toLowerCase() || (quote && f.text.toLowerCase().includes(quote)))) facts.push({ id: `f${++n}`, kind, text: t, source });
  };
  const askLabel = ask.kind === 'job' ? `a job${ask.topic ? ` at ${ask.topic}` : ''}` : ask.kind === 'intro' ? `an intro to ${about?.name ?? ask.topic ?? 'someone'}` : ask.kind === 'team' ? `teaming up${ask.event ? ` for ${ask.event}` : ''}` : ask.kind === 'question' ? `a question about ${ask.topic}` : ask.kind === 'meet' ? 'introducing yourself' : 'catching up';
  step({ tool: 'ask', label: `Reading your ask: ${askLabel}`, nodes: [] });
  const db = sql();

  // (a) the recipient, from their own pages and stated roles
  const recipient = (async () => {
    step({ tool: 'recipient', label: `Reading ${toFirst}'s own pages`, nodes: g.people[to.id] ? [{ kind: 'person', id: to.id }] : [] });
    const [row] = await db`select * from people where id = ${to.id}`;
    const p = row ? personOf(row) : to;
    const roles = await db<{ company: string; company_id: string; title: string | null; evidence: string; source_url: string | null }[]>`
      select c.name as company, c.id as company_id, cp.title, cp.evidence, cp.source_url from company_people cp join companies c on c.id = cp.company_id
      where cp.person_id = ${to.id} and not c.hidden order by cp.source_url nulls last limit 8`;
    const own: string[] = [];
    if (p.site && /^https?:\/\//.test(p.site)) { const host = p.site.replace(/^(https?:\/\/[^/]+).*$/, '$1'); own.push(`${host}%`); }
    if (p.devpost) own.push(`https://devpost.com/${p.devpost}`);
    if (p.github) own.push(`https://github.com/${p.github}`);
    const pages = own.length ? await db<{ url: string; title: string | null; markdown: string | null }[]>`
      select url, title, left(coalesce(markdown, ''), 20000) as markdown from sources where url like any(${own}::text[]) and length(coalesce(markdown, '')) > 100 order by length(url) limit 6` : [];
    return { p, roles, pages };
  })();

  // (c) the real shared history (only for someone in the graph)
  const shared = (async () => {
    step({ tool: 'shared_history', label: `Reading what you and ${toFirst} share`, nodes: g.people[to.id] ? [{ kind: 'person', id: to.id }] : [] });
    if (!g.people[to.id]) return null;
    const h = sharedHistory(g, g.meId, to.id);
    const events: SharedEvent[] = h.events.map((e) => {
      const ev = g.events[e.eventId];
      const mine = g.edges.filter((x) => x.dst.id === e.eventId && x.src.id === g.meId);
      const theirs = g.edges.filter((x) => x.dst.id === e.eventId && x.src.id === to.id);
      return { name: e.name, startsAt: e.startsAt, date: shortDate(e.startsAt), when: whenOf(e.startsAt, ev?.endsAt ?? null, now), recipientHosted: theirs.some((x) => x.kind === 'hosted'), senderHosted: mine.some((x) => x.kind === 'hosted'), senderRegistered: mine.some((x) => /registered/i.test(x.evidence)), source: e.sourceUrl };
    });
    const aboutH = about && g.people[about.id] ? sharedHistory(g, to.id, about.id) : null;
    return { h, events, aboutH };
  })();

  // (b) the topic and the recipient's tie to it
  const topic = (async () => {
    const name = o.company?.name ?? ask.topic;
    if (!name || ask.kind === 'intro') return null;
    step({ tool: 'topic', label: `Looking up ${name} and ${toFirst}'s tie to it`, nodes: [] });
    let co = o.company ?? null;
    if (!co && (ask.kind === 'job' || ask.kind === 'question')) {
      co = await findCompany(name).catch(() => null);
    }
    const label = co?.name ?? name;
    const sponsors = co ? await db<{ name: string; url: string; starts_at: Date | null }[]>`select e.name, e.url, e.starts_at from company_sponsors s join events e on e.id = s.event_id where s.company_id = ${co.id} order by e.starts_at desc nulls last limit 3` : [];
    const coRow = co ? (await db<{ url: string | null; tags: string[] | null }[]>`select url, tags from companies where id = ${co.id}`)[0] : null;
    // Other stored pages that name both the recipient and the topic (an event page, a sponsor list).
    const both = await db<{ url: string; title: string | null; markdown: string | null }[]>`
      select url, title, left(coalesce(markdown, ''), 20000) as markdown from sources where search @@ plainto_tsquery('english', ${label + ' ' + to.name})
      and markdown ilike ${'%' + label + '%'} and markdown ilike ${'%' + to.name + '%'} and url not like 'parsed:%' limit 4`;
    // A page that says the company is hiring (else the job ask is phrased as a question).
    const HIRING = new RegExp(`[^\\n]{0,120}${esc(label)}[^\\n]{0,60}(?:is hiring|we're hiring|we are hiring|open roles|join (?:our|the) team)[^\\n]{0,80}|(?:we're hiring|we are hiring|open roles|join (?:our|the) team)[^\\n]{0,60}${esc(label)}[^\\n]{0,60}`, 'i');
    const hireRows = ask.kind === 'job' ? await db<{ url: string; markdown: string | null }[]>`
      select url, left(coalesce(markdown, ''), 30000) as markdown from sources where search @@ websearch_to_tsquery('english', ${`"${label}" (hiring OR "open roles" OR "join our team")`}) and url not like 'parsed:%' limit 5` : [];
    const hiring = hireRows.map((h) => ({ url: h.url, line: HIRING.exec(h.markdown ?? '')?.[0] ?? '' })).filter((h) => h.line);
    return { label, co, sponsors, coRow, both, hiring };
  })();

  const [rec, sh, tp] = await Promise.all([recipient, shared, topic]);

  // recipient facts: stated roles first, then their headline
  const topicName = tp?.label ?? null;
  for (const r of rec.roles.slice(0, 5)) add('recipient', `${to.name} is ${r.title ? `${r.title} at` : 'at'} ${r.company} (stated on ${r.source_url ?? 'their profile'}).`, r.source_url);
  if (rec.p.headline) add('recipient', `${to.name}'s public headline: "${rec.p.headline}"`, rec.p.site ?? rec.p.links?.[0]?.url ?? null);
  if (rec.p.role && !rec.roles.length) add('recipient', `${to.name} is ${rec.p.role}.`, null);
  const hosted = g.people[to.id] ? [...new Set(g.edges.filter((e) => e.src.id === to.id && e.kind === 'hosted' && g.events[e.dst.id]).map((e) => g.events[e.dst.id].name))] : [];
  if (hosted.length) add('recipient', `${to.name} has hosted ${hosted.length} event${hosted.length === 1 ? '' : 's'} in the user's graph, e.g. ${hosted.slice(0, 3).join('; ')}.`, null);

  // topic facts: what the recipient's own pages say about it, their role there, sponsorships, pages naming both
  let recipientRole: string | null = null, aboutRole: string | null = null;
  if (tp) {
    const re = wordRe(tp.label);
    const role = rec.roles.find((r) => (tp.co && r.company_id === tp.co.id) || re.test(r.company));
    if (role) recipientRole = role.title ?? 'works there';
    for (const pg of rec.pages) for (const l of linesWith(pg.markdown ?? '', re, 4)) add('topic', `On ${to.name}'s own page (${pg.url}): "${l}"`, pg.url);
    for (const s of tp.sponsors) add('topic', `${tp.label} sponsored ${s.name}${s.starts_at ? ` (${shortDate(new Date(s.starts_at).toISOString())})` : ''}.`, s.url);
    if (tp.coRow?.url) add('topic', `${tp.label}'s site: ${tp.coRow.url}`, tp.coRow.url);
    for (const pg of tp.both) for (const l of linesWith(pg.markdown ?? '', re, 2)) add('topic', `On ${(pg.title ?? pg.url).split(/\s+[-·|:]\s+|:\s/)[0].slice(0, 60)} (${pg.url}): "${l}"`, pg.url);
    if (about && tp.co) {
      const [ar] = await db`select title from company_people where company_id = ${tp.co.id} and person_id = ${about.id} limit 1`;
      if (ar) aboutRole = (ar.title as string | null) ?? 'works there';
    }
  } else if (ask.kind !== 'intro') {
    // No topic: what the recipient says they do now, from their own pages.
    for (const pg of rec.pages.slice(0, 2)) for (const l of linesWith(pg.markdown ?? '', /\b(?:founder|founded|lead|building|engineer|ceo|cto|head of|working on|currently|student|studying)\b/i, 2)) add('recipient', `On ${to.name}'s own page (${pg.url}): "${l}"`, pg.url);
  }
  const jobLine = tp?.hiring?.[0];
  const jobSource = jobLine?.line ? jobLine.url : null;
  if (jobLine?.line) add('topic', `A public page says: "${cleanLine(jobLine.line)}"`, jobLine.url);

  // shared facts: events with tense, direct mutual people, projects
  const events = sh?.events ?? [];
  for (const e of events.slice(0, 4)) {
    const who = e.recipientHosted ? `${toFirst} ${e.when === 'upcoming' ? 'is hosting' : e.when === 'now' ? 'is hosting' : 'hosted'} it` : `${toFirst} ${e.when === 'upcoming' ? 'is going' : e.when === 'now' ? 'is there' : 'was there'}`;
    const mine = e.senderHosted ? `${firstName(me.name)} ${e.when === 'upcoming' ? 'is hosting' : 'hosted'}` : e.when === 'upcoming' ? `${firstName(me.name)} is registered` : e.when === 'now' ? `${firstName(me.name)} is there` : `${firstName(me.name)} was there`;
    add('shared', `${e.when === 'upcoming' ? 'UPCOMING' : e.when === 'now' ? 'ON NOW' : e.when === 'past' ? 'PAST' : 'UNDATED'} event: ${e.name}${e.date ? ` (${e.date})` : ''}. ${who}; ${mine}.`, e.source);
  }
  const projects = sh?.h.projects.map((p) => p.title) ?? [];
  for (const p of sh?.h.projects.slice(0, 3) ?? []) add('shared', `${firstName(me.name)} and ${toFirst} built "${p.title}" together.`, p.sourceUrl);
  const mutual = (sh?.h.mutual ?? []).map((id) => g.people[id]?.name).filter((x): x is string => !!x);
  if (mutual.length) add('shared', `People both ${firstName(me.name)} and ${toFirst} know directly: ${mutual.slice(0, 4).join(', ')}.`, null);
  if (about && sh?.aboutH) {
    for (const p of sh.aboutH.projects.slice(0, 2)) add('about', `${toFirst} and ${about.name} built "${p.title}" together.`, p.sourceUrl);
    for (const e of sh.aboutH.events.slice(0, 2)) add('about', `${toFirst} and ${about.name} were both at ${e.name}${e.startsAt ? ` (${shortDate(e.startsAt)})` : ''}.`, e.sourceUrl);
  }
  if (about && aboutRole && topicName) add('about', `${about.name} is ${aboutRole === 'works there' ? 'at' : `${aboutRole} at`} ${topicName}.`, null);

  const names = [me.name, to.name, ...(about ? [about.name] : []), ...(topicName ? [topicName] : []), ...rec.roles.map((r) => r.company), ...events.map((e) => e.name), ...projects, ...mutual, ...hosted, ...(tp?.sponsors.map((s) => s.name) ?? [])];
  return {
    today: torontoDate(new Date(now).toISOString())!, channel: o.channel,
    me: { id: me.id, name: me.name, first: firstName(me.name) }, to: { id: to.id, name: to.name, first: toFirst },
    about: about ? { id: about.id, name: about.name, first: firstName(about.name) } : null,
    ask, topic: topicName ? { name: topicName, companyId: tp?.co?.id ?? null, recipientRole, aboutRole } : null,
    facts, events, projects, mutual, jobSource, names: [...new Set(names.filter(Boolean))],
  };
}

/** The shared facts a draft card shows as evidence (each true in the graph). */
export function researchEvidence(r: DraftResearch): string[] {
  const t = r.to.first;
  const out: string[] = [];
  for (const p of r.projects.slice(0, 2)) out.push(`You and ${t} built "${p}" together`);
  for (const e of r.events.slice(0, 3)) {
    const d = e.date ? ` (${e.date})` : '';
    if (e.when === 'upcoming') out.push(e.recipientHosted ? `${t} is hosting ${e.name}${d}; you're registered` : `You and ${t} are both going to ${e.name}${d}`);
    else if (e.when === 'now') out.push(`You and ${t} are both at ${e.name} now`);
    else out.push(e.recipientHosted ? `${t} hosted ${e.name}${d}; you were there` : `You and ${t} were both at ${e.name}${d}`);
  }
  if (r.mutual.length) out.push(`You both know ${r.mutual.slice(0, 3).join(', ')}`);
  for (const f of r.facts) if (f.kind === 'about') out.push(f.text.replace(/\.$/, ''));
  for (const f of r.facts) if (f.kind === 'topic' && f.text.startsWith(`On ${r.to.name}'s own page`)) out.push(f.text.replace(/^On (.+?)'s own page \([^)]*\): /, `${t}'s own page: `).slice(0, 200));
  return [...new Set(out)].slice(0, 6);
}

// ---------------------------------------------------------------- the check

export const CHANNEL_CAP: Record<Channel, number> = { imessage: 320, linkedin: 300, x: 280, instagram: 320, gmail: 1100 };
const META = /\b(?:this|the|a|my) (?:draft|template|message)\b(?! (?:is|was) (?:sent|not sent))|\bstarting point\b|\bplaceholder\b|\bgeneric\b|\bas an ai\b|\bthe tool\b|\[[^\]]{2,}\]|\{[^}]{2,}\}|\bTODO\b|\bfeel free to (?:edit|adjust|tweak)\b/i;
/** Feelings or reasons the facts never state. */
const INVENTED = /\b(?:was|were) (?:so )?fun\b|\bfun to build\b|\bwork(?:ed)? (?:so )?well\b|\bi know you(?! (?:are|'re) (?:a|an|the)\b)|\byou know how\b|\bfeels like (?:time|a good)\b|\bbig fan\b|\bi'?ve heard\b|\bi admire\b|\bhope (?:this|you're|you are) (?:finds|doing)\b|\breaching out\b|\btouching base\b|\bi figured\b|\bfigured i'?d\b|\bon my radar\b|\bwould be great\b/i;
const PRONOUN = /\b(?:he|she|him|her|his|hers|himself|herself)\b/i;
const CLAIMS_OPENING = /\b(?:is|are|you'?re|you are|they'?re|team'?s|team is)\s+(?:currently\s+|actively\s+)?hiring\b|\b(?:the|an?|your) (?:open|new)? ?(?:role|position|opening|job posting)\b(?! at)|\bopen (?:roles?|positions?)\b|\bthe opening\b/i;
const PAST_WORDS = /\b(?:were|was|went|attended|met at|had a|it was|last (?:week|month)|loved|enjoyed|great time|good to see you at)\b/i;
const FUTURE_WORDS = /\b(?:will|going to|see you (?:at|there)|coming up|upcoming|next week|registered for|'ll|looking forward|can't wait)\b/i;

/** Words a capitalised token may be at the start of a sentence without being a name. */
const COMMON = new Set(('i a an the and but or so if it its it\'s this that these those there here hey hi hello dear thanks thank cheers best yo quick would could can should will shall may might do does did is are was were be been have has had ' +
  'what when where who why how which whether any anything some something nothing everything every each all both either neither not no yes ok okay sure also just really still even only much many more most less few lot ' +
  'saw see seen noticed noticing read reading heard love loved like liked enjoyed curious wondering wonder hoping hope glad happy great nice good cool awesome excited keen interested thrilled ' +
  'congrats congratulations quick small big new old first last next ' +
  'looking look looks want wanted wanting thinking think thought know knew let let\'s lets mind open happy free around about after before since until while during ' +
  'we we\'re we\'ve we\'d we\'ll you you\'re you\'ve you\'d you\'ll your yours i\'m i\'ve i\'d i\'ll my me our us they them their he she it ' +
  'are am is was being ' +
  'also anyway btw ps p.s. re fwd subject question questions chat call coffee intro introduction hiring roles role job jobs work working team teams career careers ' +
  'monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec ' +
  'toronto canada ai ml gtm ceo cto cfo coo vp hq dm dms imessage email linkedin github devpost x instagram').split(/\s+/));

function capitalised(text: string): { word: string; start: boolean }[] {
  const out: { word: string; start: boolean }[] = [];
  for (const sentence of text.split(/(?<=[.!?:])\s+|\n+/)) {
    const words = sentence.split(/\s+/).filter(Boolean);
    words.forEach((w, i) => {
      const clean = w.replace(/^[^\p{L}\p{N}#]+|[^\p{L}\p{N}#'’]+$/gu, '').replace(/['’](?:s|d|ll|m|re|ve|t)$/i, '');
      if (/^\p{Lu}/u.test(clean)) out.push({ word: clean, start: i === 0 || /^(?:hey|hi|hello|dear)\b/i.test(words[i - 1] ?? '') });
    });
  }
  return out;
}

/** An event name as people write it: the part before a colon, dash or parenthesis ("MakersLounge Meetup #14"). */
export const eventShortName = (name: string) => name.split(/\s*[:|(–—]\s*|\s+-\s+/)[0].trim();

/** Why a draft is not fit to show, or an empty list. Pure: every check is against the research facts. */
export function checkDraft(d: { subject: string | null; body: string; blurb: string }, r: DraftResearch): string[] {
  const problems: string[] = [];
  const all = [d.subject ?? '', d.body, d.blurb].join('\n');
  const low = all.toLowerCase();
  if (!d.body.trim()) return ['the message is empty'];
  if (META.test(all)) problems.push('it talks about the draft itself or has a placeholder; write only the message');
  if (INVENTED.test(all)) problems.push(`"${all.match(INVENTED)![0]}" states a feeling or reason the facts do not give; drop it`);
  if (PRONOUN.test(all)) problems.push('it uses a gendered pronoun; use first names or "they"');
  if (d.body.length > CHANNEL_CAP[r.channel]) problems.push(`the message is ${d.body.length} characters; keep it under ${CHANNEL_CAP[r.channel]}`);
  if (!d.body.toLowerCase().includes(r.to.first.toLowerCase())) problems.push(`the message does not greet ${r.to.first} by name`);
  // the topic the user asked about must be named in the message and in the blurb
  if (r.topic && !wordRe(r.topic.name).test(d.body)) problems.push(`the message never names ${r.topic.name}, which is what the user asked about`);
  if (r.topic && d.blurb && !wordRe(r.topic.name).test(d.blurb)) problems.push(`the blurb never names ${r.topic.name}`);
  if (r.about && !wordRe(r.about.name).test(d.body) && !wordRe(r.about.first).test(d.body)) problems.push(`the message never names ${r.about.name}, who the user wants to meet`);
  if (r.ask.kind === 'job' && !/\b(?:hiring|roles?|jobs?|positions?|opening|openings|work(?:ing)? (?:at|with|on)|join|team|opportunit(?:y|ies)|internships?|building|refer)\b/i.test(d.body)) problems.push('the message does not ask about a job or opportunity, which is what the user asked for');
  // no opening claimed without a source
  if (r.ask.kind === 'job' && !r.jobSource) for (const s of d.body.split(/(?<=[.!?])\s+/)) if (CLAIMS_OPENING.test(s) && !s.trim().endsWith('?')) { problems.push(`"${s.trim()}" claims there is an opening, but no public page says so; ask it as a question`); break; }
  // every proper name must come from the facts
  const vocab = new Set<string>();
  for (const t of [...r.names, ...r.facts.map((f) => f.text), r.me.name, r.to.name, r.today]) for (const w of t.toLowerCase().split(/[^\p{L}\p{N}#]+/u)) if (w) vocab.add(w);
  const unknown = new Set<string>();
  for (const { word, start } of capitalised(all)) {
    const parts = word.toLowerCase().split(/[^\p{L}\p{N}#]+/u).filter(Boolean);
    if (!parts.length || parts.every((p) => vocab.has(p) || COMMON.has(p) || /^\d+$/.test(p) || /^#\d+$/.test(p))) continue;
    // At the start of a sentence a plain English word is capitalised too ("Catching up", "Hoping", "Thanks"): only a word that reads
    // like a name there (no inflection, or CamelCase) counts.
    if (start && !/\p{Ll}\p{Lu}/u.test(word) && parts.every((p) => COMMON.has(p) || p.length <= 2 || /(?:ing|ed|ly|s)$/.test(p))) continue;
    unknown.add(word);
  }
  if (unknown.size) problems.push(`it names ${[...unknown].slice(0, 4).map((w) => `"${w}"`).join(', ')}, which is not in the facts; use only names from the facts`);
  // event tense against today
  for (const e of r.events) {
    const short = eventShortName(e.name);
    const keys = [e.name, short].filter((k) => k.length >= 5);
    for (const s of all.split(/(?<=[.!?])\s+|\n+/)) {
      if (!keys.some((k) => s.toLowerCase().includes(k.toLowerCase()))) continue;
      if (e.when === 'upcoming' && PAST_WORDS.test(s) && !FUTURE_WORDS.test(s)) problems.push(`"${s.trim()}" puts ${short} in the past, but it is on ${e.date ?? 'a later date'}, after today (${r.today})`);
      if (e.when === 'past' && FUTURE_WORDS.test(s) && !PAST_WORDS.test(s)) problems.push(`"${s.trim()}" makes ${short} sound upcoming, but it already happened (${e.date ?? 'before today'})`);
    }
  }
  // no shared fact the graph does not have
  if (!r.events.length && /\bwe (?:were|are) both at\b|\bwe met\b|\bsaw you at\b/i.test(low)) problems.push('it claims a shared event or meeting, but the facts have none');
  if (!r.projects.length && /\bwe built\b|\bbuilt .* together\b/i.test(low)) problems.push('it claims a shared project, but the facts have none');
  return [...new Set(problems)];
}

/** A sentence that comments on a draft instead of helping ("the draft is generic", "add your ask before sending"): never shown. */
export function isDraftCritique(sentence: string): boolean {
  const s = sentence.toLowerCase();
  if (!/\bdraft|\bnote\b|\bmessage\b|\bit\b/.test(s)) return false;
  return /\b(?:generic|starting point|placeholder|doesn'?t (?:yet )?mention|does not (?:yet )?mention|doesn'?t (?:yet )?(?:include|cover|say)|does not (?:yet )?(?:include|cover|say)|wrongly|incorrect(?:ly)?|is wrong|treat it as|add (?:your|that|the|a)\b[^.]*\bbefore sending|before sending|personali[sz]e it|you may want to|you might want to|isn'?t about|is not about|only asks|catch-up note|catch-up opener|generic opener|tool returned|draft tool)\b/.test(s);
}

// ---------------------------------------------------------------- the writer

export type GroundedCall = (system: string, user: string) => Promise<string>;
export const GROUNDED_MODEL = () => process.env.OPENROUTER_DRAFT_GROUNDED_MODEL ?? process.env.OPENROUTER_MODEL ?? 'anthropic/claude-sonnet-5.5';
const defaultCall: GroundedCall = async (system, user) => {
  const res = await frontier().chat.completions.create({
    model: GROUNDED_MODEL(), temperature: 0.3, max_tokens: 2500, reasoning: { effort: 'low' },
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  } as never, { timeout: 20_000, maxRetries: 0 });
  return (res as { choices: { message?: { content?: string | null } }[] }).choices[0]?.message?.content ?? '';
};

function askText(r: DraftResearch): string {
  const t = r.topic?.name;
  switch (r.ask.kind) {
    case 'job': return r.about ? `ask ${r.to.first} to introduce ${r.me.first} to ${r.about.name}${t ? ` about working at ${t}` : ''}`
      : r.topic?.recipientRole ? `ask ${r.to.first}, who works at ${t}, about working at ${t}: whether the team is hiring and who to talk to`
      : `ask ${r.to.first} about working at ${t ?? 'their company'} and who to talk to`;
    case 'intro': return `ask ${r.to.first} to introduce ${r.me.first} to ${r.about?.name ?? r.ask.topic ?? 'someone'}`;
    case 'team': return `ask ${r.to.first} to team up${r.ask.event ? ` for ${r.ask.event}` : ''}`;
    case 'meet': return `introduce ${r.me.first} to ${r.to.first} and ask for a short chat`;
    case 'question': return `ask ${r.to.first} about ${t}`;
    default: return `catch up with ${r.to.first}`;
  }
}

export function groundedPrompt(r: DraftResearch): { system: string; user: string } {
  const gm = r.channel === 'gmail';
  const system = [
    `You write one message from ${r.me.name} to ${r.to.name}, as ${r.me.first} in the first person, and a short blurb about ${r.me.first} that ${r.to.first} could forward.`,
    `Today is ${r.today} in Toronto (America/Toronto). Every event in the facts is marked PAST, ON NOW or UPCOMING against today. Write a PAST event in the past tense ("we were both at"), an UPCOMING one as upcoming ("see you at ... on Dec 15", "I'm registered for ..."), never the other way.`,
    `What the user asked for: ${askText(r)}. The message must make that ask clearly, in its first two sentences.`,
    r.topic ? `Name ${r.topic.name} in the message and in the blurb. Never name any other company, product, place or event that is not in the facts, even one you know or one that seems related.` : 'Never name any company, product, place or event that is not in the facts.',
    r.ask.kind === 'job' && !r.jobSource ? `No public page says ${r.topic?.name ?? 'the company'} is hiring: ask it as a question ("Is the ${r.topic?.name ?? ''} team hiring?", "I'd love to hear what you're building at ${r.topic?.name ?? 'there'}"), never state there is an opening.` : '',
    r.about ? `Refer to ${r.about.name} by name ("${r.about.first}") or "they"; never "she", "her", "he", "him", "his".` : '',
    !r.events.length && !r.projects.length && !r.mutual.length ? `${r.me.first} and ${r.to.first} share no history in the facts: this is a first message. Do not imply you know each other; say in a few words why you are writing to ${r.to.first} (their stated role).` : '',
    'Use only the facts given. Pick the one or two most specific facts that tie the two people or explain why this recipient (a project built together, the recipient hosting an event the sender is going to, the recipient\'s role at the company). Do not list everything and do not repeat the recipient\'s own page back at them word for word.',
    'Sound like a real person texting a contact: short, specific, warm but plain. Give no reason the facts do not state ("so you know how I work", "it feels like time to talk", "I figured you\'re the right person"). No filler ("I hope this finds you well", "reaching out", "touching base"), no flattery, no feelings the facts do not support. Use first names. Never write he, she, him, her, his or hers.',
    gm ? `Channel: email. Body starts "Hi ${r.to.first}," on its own line and ends with "Thanks,\\n${r.me.first}". Three to five short sentences in between. Subject: a few plain words about the ask.` : r.channel === 'linkedin' ? `Channel: LinkedIn message. A short professional note starting "Hi ${r.to.first}, it's ${r.me.first}." Two or three plain sentences, ending "Thank you!". Under ${CHANNEL_CAP.linkedin - 40} characters. Subject null.` : `Channel: ${r.channel === 'x' ? 'X DM' : r.channel === 'instagram' ? 'Instagram DM' : 'text message'}. One short paragraph starting "Hey ${r.to.first}, it's ${r.me.first}." Under ${CHANNEL_CAP[r.channel] - 40} characters. Subject null.`,
    `The blurb: one or two sentences in the third person about ${r.me.name}: what ${r.me.first} wants (${askText(r).replace(/^ask \S+ /, '')}) and the single most relevant true fact. No "they/them" for ${r.me.first}.`,
    'Never comment on the message, the facts or your instructions; never say something is missing. Write only the message.',
    'Return only JSON: {"subject": string or null, "body": string, "blurb": string}.',
  ].filter(Boolean).join('\n');
  const user = JSON.stringify({
    today: r.today, sender: r.me.name, recipient: r.to.name, introduceTo: r.about?.name ?? null, ask: askText(r), topic: r.topic?.name ?? null,
    recipientRoleAtTopic: r.topic?.recipientRole ?? null, facts: r.facts.map((f) => `${f.id}: ${f.text}`),
  });
  return { system, user };
}

function parseOut(raw: string): { subject: string | null; body: string; blurb: string } | null {
  const t = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const m = t.match(/\{[\s\S]*\}/);
  try {
    const j = JSON.parse(m ? m[0] : t) as { subject?: unknown; body?: unknown; blurb?: unknown };
    if (typeof j.body !== 'string') return null;
    const tidyOut = (x: string) => x.trim().replace(/[}\]"]+$/, '').trim();
    return { subject: typeof j.subject === 'string' && j.subject.trim() ? tidyOut(j.subject) : null, body: tidyOut(j.body), blurb: typeof j.blurb === 'string' ? tidyOut(j.blurb) : '' };
  } catch { return null; }
}

/** A plain draft built in code from the research alone: always passes the checks, used when the model fails them twice. */
export function codeDraft(r: DraftResearch): { subject: string | null; body: string; blurb: string } {
  const t = r.topic?.name;
  const ev = r.events.find((e) => e.when === 'upcoming' || e.when === 'now') ?? r.events.find((e) => e.when === 'past') ?? null;
  const evName = ev ? eventShortName(ev.name) : null;
  const shared = r.projects[0] ? `We built ${r.projects[0]} together.`
    : ev ? ev.when === 'upcoming' ? (ev.recipientHosted ? `I'm registered for ${evName}${ev.date ? ` on ${ev.date.replace(/, \d{4}$/, '')}` : ''}, so see you there.` : `We're both going to ${evName}.`)
      : ev.when === 'now' ? `We're both at ${evName} right now.` : `We were both at ${evName}.`
    : '';
  const role = r.topic?.recipientRole && r.topic.recipientRole !== 'works there' ? `I saw you're ${r.topic.recipientRole} at ${t}.` : r.topic?.recipientRole ? `I saw you're at ${t}.` : '';
  const ask = (() => {
    switch (r.ask.kind) {
      case 'job': return r.about ? `Could you introduce me to ${r.about.name} at ${t}? I'd like to hear how the team hires.` : r.topic?.recipientRole ? `Is the ${t} team hiring? I'd love to hear what you're building there.` : `Do you know if ${t} is hiring, or who I should talk to there?`;
      case 'intro': { const p = r.facts.find((f) => f.kind === 'about' && / built "/.test(f.text))?.text.match(/built "([^"]+)"/)?.[1]; return `Could you introduce me to ${r.about?.name ?? r.ask.topic}?${p && r.about ? ` You and ${r.about.first} built ${p} together.` : ''}`; }
      case 'team': return `Want to team up${r.ask.event ? ` for ${r.ask.event}` : ''}?`;
      case 'meet': return 'Would you be open to a quick chat?';
      case 'question': return `Could I ask you a couple of questions about ${t}?`;
      default: return 'Want to catch up?';
    }
  })();
  const lines = [role, ask, shared].filter(Boolean);
  const body = r.channel === 'gmail' ? [`Hi ${r.to.first},`, '', `It's ${r.me.first}. ${lines.join(' ')}`, '', 'Thanks,', r.me.first].join('\n') : r.channel === 'linkedin' ? `Hi ${r.to.first}, it's ${r.me.first}. ${lines.join(' ')} Thank you!` : `Hey ${r.to.first}, it's ${r.me.first}. ${lines.join(' ')}`;
  const want = r.ask.kind === 'job' ? `${r.me.name} is interested in working at ${t}.` : r.ask.kind === 'intro' ? `${r.me.name} would like to meet ${r.about?.name ?? r.ask.topic}.` : r.ask.kind === 'team' ? `${r.me.name} would like to team up with ${r.to.first}${r.ask.event ? ` for ${r.ask.event}` : ''}.` : r.ask.kind === 'question' ? `${r.me.name} has a few questions about ${t}.` : `${r.me.name} would like to catch up with ${r.to.first}.`;
  const tie = r.projects[0] ? `${r.me.first} and ${r.to.first} built ${r.projects[0]} together.` : ev ? (ev.when === 'upcoming' ? `${r.me.first} is registered for ${evName}${ev.recipientHosted ? `, which ${r.to.first} is hosting` : ''}.` : ev.when === 'now' ? `${r.me.first} and ${r.to.first} are both at ${evName}.` : `${r.me.first} and ${r.to.first} were both at ${evName}.`) : '';
  const subject = r.channel === 'gmail' ? (r.ask.kind === 'job' ? `Working at ${t}?` : r.ask.kind === 'intro' ? `Intro to ${r.about?.name ?? r.ask.topic}?` : r.ask.kind === 'team' ? 'Team up?' : r.ask.kind === 'question' ? `A question about ${t}` : 'Catching up') : null;
  return { subject, body, blurb: [want, tie].filter(Boolean).join(' ') };
}

export interface GroundedResult { draft: Draft; problems: string[][]; attempts: number; ms: number }

/** Writes from the research, checks, retries once with the problems, then falls back to the code draft. Never throws. */
export async function writeGrounded(r: DraftResearch, call: GroundedCall = defaultCall): Promise<GroundedResult> {
  const t0 = Date.now();
  const { system, user } = groundedPrompt(r);
  const problems: string[][] = [];
  let feedback = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    let out: ReturnType<typeof parseOut> = null;
    try { out = parseOut(await call(system, feedback ? `${user}\n\nYour last version was rejected for these reasons; fix every one and keep everything else true:\n- ${feedback}` : user)); } catch (e) { problems.push([`model call failed: ${String((e as Error)?.message ?? e).slice(0, 80)}`]); continue; }
    if (!out) { problems.push(['the model did not return JSON']); feedback = 'Return only the JSON object.'; continue; }
    const p = checkDraft(out, r);
    problems.push(p);
    if (!p.length) return { draft: { channel: r.channel, ...out, source: 'model' }, problems, attempts: attempt, ms: Date.now() - t0 };
    feedback = p.join('\n- ');
    if (process.env.DRAFT_DEBUG) console.error('grounded draft rejected:', p, JSON.stringify(out));
  }
  const c = codeDraft(r);
  return { draft: { channel: r.channel, ...c, source: 'template' }, problems, attempts: 2, ms: Date.now() - t0 };
}

/** Research then write: the whole grounded draft. */
export async function groundedDraft(o: ResearchInput, call?: GroundedCall): Promise<GroundedResult & { research: DraftResearch }> {
  const research = await researchDraft(o);
  const res = await writeGrounded(research, call);
  return { ...res, research };
}

// ---------------------------------------------------------------- route sentences

/** One clean clause for a link between two people ("you and Aathithya built Bin Buddy together"). */
export function linkClause(x: string, y: string, evidence: string, g?: Graph, now = Date.now()): string {
  const ev = evidence.replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '');
  const built = /^Built\s+"([^"]+)"\s+together/i.exec(ev);
  if (built) return `${x} and ${y} built "${built[1]}" together`;
  const both = /^Both at\s+(.+)$/i.exec(ev);
  if (both) {
    const e = g ? Object.values(g.events).find((v) => v.name === both[1]) : undefined;
    const w = e ? whenOf(e.startsAt, e.endsAt, now) : 'past';
    return w === 'upcoming' ? `${x} and ${y} are both going to ${both[1]}` : w === 'now' ? `${x} and ${y} are both at ${both[1]}` : `${x} and ${y} were both at ${both[1]}`;
  }
  const work = /^Both work at\s+(.+)$/i.exec(ev);
  if (work) return `${x} and ${y} both work at ${work[1]}`;
  return `${x} and ${y} are linked (${ev.charAt(0).toLowerCase()}${ev.slice(1)})`;
}
