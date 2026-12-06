import { sharedHistory } from './graph';
import { HERE_NOW } from './db';
import { torontoDate } from './cityq';
import { frontier } from './llm';
import type { Graph, NodeRef, Person } from './types';

export type Channel = 'imessage' | 'linkedin' | 'instagram' | 'x' | 'gmail';

const linkedinOf = (p: Person) => p.links?.find((l) => l.platform === 'linkedin')?.url ?? null;

export function pickChannel(p: Person, mode: 'in' | 'hired'): Channel {
  if (mode === 'hired' && linkedinOf(p)) return 'linkedin';
  if (mode === 'hired' && p.email) return 'gmail';
  if (p.x) return 'x';
  if (p.instagram) return 'instagram';
  if (p.email) return 'gmail';
  return 'imessage';
}

export interface Draft {
  channel: Channel; subject: string | null; body: string; blurb: string;
  /** How the text was made: 'code' (fully determined by the facts), 'model' (fast model, guarded), 'template' (model text broke a rule or was too slow). */
  source?: 'code' | 'model' | 'template';
}

export interface DraftArgs {
  me: Person; to: Person; about: Person | null; target: NodeRef; targetName: string;
  /** What the sender asked for when it is not an intro or a door: 'team' = team up (for `event` when known). Without it: catch up. */
  purpose?: { kind: 'team' | 'meet'; event?: string | null } | null;
  evidence: string[]; channel: Channel;
  /** Real shared moments between me and the recipient, from sharedHistory. Kept for old callers; facts below supersede it. */
  moments?: string[];
  /** Labelled facts per pair of people, from draftFacts(). */
  facts?: DraftFacts;
  /** Set for a job-at-a-company door: how strong the tie to the recipient is, and one public fact about the recipient (outside tier). */
  company?: { tier: CompanyTier; fact?: string | null };
}
export type CompanyTier = 'teammate' | 'acquaintance' | 'oneHop' | 'outside';

/** Shared history between two specific people. */
export interface PairFacts { projects: string[]; events: string[]; latest?: { name: string; date: string | null } | null }
/** What the sender can truthfully say about themselves, from the graph. */
export interface SenderFacts { projects: { title: string; partner: string | null }[]; eventCount: number; hereNow: string | null }
export interface DraftFacts { meTo: PairFacts; toAbout: PairFacts; meAbout: PairFacts; me?: SenderFacts }

const EMPTY: PairFacts = { projects: [], events: [], latest: null };
const pair = (g: Graph, a: string, b: string): PairFacts => {
  if (!a || !b || a === b) return EMPTY;
  const h = sharedHistory(g, a, b);
  const first = h.events[0];
  return { projects: h.projects.map((p) => p.title).slice(0, 2), events: h.events.map((e) => e.name).slice(0, 2), latest: first ? { name: first.name, date: first.startsAt } : null };
};
const nameOf = (p: Person | undefined) => (p ? callName(p) ?? p.name : '');

function senderFacts(g: Graph, meId: string): SenderFacts {
  const titles = new Map<string, string | null>();
  const events = new Set<string>();
  let hereNow: string | null = null;
  for (const e of g.edges) {
    if (e.kind === 'teammate' && (e.src.id === meId || e.dst.id === meId)) {
      const title = e.evidence.match(/"([^"]+)"/)?.[1];
      if (title && !titles.has(title)) titles.set(title, nameOf(g.people[e.src.id === meId ? e.dst.id : e.src.id]) || null);
    }
    if (e.kind === 'attended' && e.src.id === meId && e.dst.kind === 'event' && g.events[e.dst.id]) {
      events.add(e.dst.id);
      if (e.evidence === HERE_NOW) hereNow = g.events[e.dst.id].name;
    }
  }
  return { projects: [...titles].slice(0, 8).map(([title, partner]) => ({ title, partner })), eventCount: events.size, hereNow };
}

/** Who shares what with whom, kept apart so a draft can never pair a project with the wrong person. */
export function draftFacts(g: Graph, meId: string, toId: string, aboutId: string | null): DraftFacts {
  return { meTo: pair(g, meId, toId), toAbout: aboutId ? pair(g, toId, aboutId) : EMPTY, meAbout: aboutId ? pair(g, meId, aboutId) : EMPTY, me: senderFacts(g, meId) };
}
/** A model call. `onDelta` receives text as it streams (optional: test fakes return the whole text). */
export type ModelCall = (system: string, user: string, onDelta?: (text: string) => void) => Promise<string>;

/** The fast draft model, through the same OpenRouter key: no reasoning, a short answer, fastest provider first. */
export const DRAFT_MODEL = () => process.env.OPENROUTER_DRAFT_MODEL ?? 'anthropic/claude-haiku-5.5';
const defaultModel: ModelCall = async (system, user, onDelta) => {
  const stream = (await frontier().chat.completions.create({
    model: DRAFT_MODEL(), temperature: 0.4, max_tokens: 350, stream: true,
    reasoning: { effort: 'none' }, provider: { sort: 'throughput' },
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  } as never)) as unknown as AsyncIterable<{ choices?: { delta?: { content?: string | null } }[] }>;
  let out = '';
  for await (const c of stream) {
    const d = c.choices?.[0]?.delta?.content;
    if (d) { out += d; onDelta?.(d); }
  }
  return out;
};

/** Real moments (events, projects) shared between two people, newest first, as short sentences. */
export function momentsBetween(g: Graph, a: string, b: string): string[] {
  const h = sharedHistory(g, a, b);
  return [
    ...h.events.map((e) => `we were both at ${e.name}${e.startsAt ? ` (${torontoDate(e.startsAt)})` : ''}`),
    ...h.projects.map((p) => `we built "${p.title}" together`),
  ];
}

/** A human first name for someone, or null when the display name is just a handle (like "ethanchac cha"). */
export function callName(p: Person): string | null {
  const first = p.name.trim().split(/\s+/)[0] ?? '';
  const handles = [p.devpost, p.github, p.x, p.instagram].filter(Boolean).map((h) => String(h).toLowerCase().replace(/^@/, ''));
  // Names are title-cased on write, so a first word that is still all lowercase and equals a handle is a username, not a name.
  if (!first || /\d/.test(first) || (first === first.toLowerCase() && handles.some((h) => h === first || (h.startsWith(first) && first.length > 6)))) return null;
  return first;
}

const firstOf = (p: Person) => callName(p) ?? p.name;
const clause = (f: PairFacts, withEvents = true): string => {
  // A shared project is the real tie; big-event co-attendance is only added when there is no project.
  const parts = [...f.projects.map((t) => `built ${t} together`), ...(withEvents && f.events.length && !f.projects.length ? [`were both at ${f.events.join(' and ')}`] : [])];
  return parts.join(' and ');
};
const sentence = (x: string, y: string, f: PairFacts): string => { const c = clause(f); return c ? `${x} and ${y} ${c}` : ''; };
const allItems = (f: PairFacts) => [...f.projects, ...f.events];
const lowerFirst = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
const when = (iso: string | null | undefined) => { const d = iso ? new Date(iso) : null; return d && !Number.isNaN(+d) ? d.toLocaleString('en', { month: 'short', year: 'numeric', timeZone: 'America/Toronto' }) : ''; };

/** The words used for each person and the facts that belong to each pair, resolved once in code. */
function roles(a: DraftArgs) {
  const facts: DraftFacts = a.facts ?? { meTo: EMPTY, toAbout: EMPTY, meAbout: EMPTY };
  const sf = a.me.name.trim().split(/\s+/)[0] ?? a.me.name;
  const rf = firstOf(a.to);
  const about = a.about && a.about.id !== a.to.id ? a.about : null;
  const door = about ? (a.targetName && a.targetName !== about.name ? a.targetName : null) : (a.target.kind === 'event' || a.target.kind === 'place' || a.target.kind === 'company' || a.target.kind === 'niche' ? a.targetName : null);
  const doorKind = a.target.kind;
  const why = a.company?.tier === 'outside' ? a.company.fact ?? null : door ? a.evidence.find((e) => e.toLowerCase().includes(door.toLowerCase())) ?? null : null;
  return { facts, sf, rf, about, af: about ? firstOf(about) : null, door, doorKind, why, company: a.company, purpose: about || door ? null : a.purpose ?? null };
}
type Roles = ReturnType<typeof roles>;

/** The one-line ask, by what kind of thing the door is. */
function askLine(r: Roles, forBlurb: boolean): string {
  const { sf, rf, about, af, door } = r;
  const doorKind = r.doorKind === 'company' ? 'place' : r.doorKind;
  const tier = r.company?.tier;
  if (door && !about && r.doorKind === 'niche') {
    if (forBlurb) return `${sf} is getting into ${door}.`;
    if (tier === 'outside') return `I'm getting into ${door} and would like to hear what you are working on. Would you be open to a quick chat?`;
    return `I'm getting into ${door}. Could you tell me what you are building and who else is worth knowing?`;
  }
  if (door && !about && r.doorKind === 'company') {
    if (forBlurb) return `${sf} is interested in roles at ${door}.`;
    if (tier === 'teammate') return `could you refer me at ${door}, or tell me what the team is like?`;
    if (tier === 'outside') return `I'm interested in roles at ${door}. Would you be open to telling me how the team hires?`;
    return `could you tell me what ${door} is like, and who to talk to about a role?`;
  }
  if (forBlurb) {
    if (door) return doorKind === 'place' ? `${sf} wants to learn about working at ${door}.` : `${sf} wants to hear how taking part in ${door} works.`;
    return about ? `${sf} wants to meet ${af}.` : r.purpose?.kind === 'team' ? `${sf} would like to team up with ${rf}${r.purpose.event ? ` for ${r.purpose.event}` : ''}.` : `${sf} would like to catch up with ${rf}.`;
  }
  if (about) return `could you introduce me to ${about.name}${door ? ` for ${door}` : ''}?`;
  if (door) return doorKind === 'place' ? `could you tell me what working at ${door} is like?` : `could you tell me about ${door}, or help me get in?`;
  if (r.purpose?.kind === 'team') return `want to team up${r.purpose.event ? ` for ${r.purpose.event}` : ''}?`;
  if (r.purpose?.kind === 'meet') return `I'd like to introduce myself.`;
  return 'want to catch up?';
}

const ROLE_VERB: Record<string, string> = { judge: 'judging', mentor: 'mentoring at', organizer: 'organizing', organiser: 'organizing', speaker: 'speaking at', host: 'hosting', sponsor: 'sponsoring', volunteer: 'volunteering at' };
/** "Judge at Hack the Valley X: Senior Consultant / CGI" -> "I saw you're judging Hack the Valley X as a Senior Consultant at CGI." (short: without the headline). */
export function roleWhy(why: string, short = false): string | null {
  const m = why.match(/^(judge|mentor|organi[sz]er|speaker|host|sponsor|volunteer)s? (?:at|of|for) (.+?)(?::\s*(.+))?$/i);
  if (!m) return null;
  const head = (m[3] ?? '').split(/,|;|\(| - | \| /)[0].replace(/\s+(?:\/|@)\s+/g, ' at ').trim();
  const role = head && head.length <= 48 && !short ? ` as ${/^[aeiou]/i.test(head) ? 'an' : 'a'} ${head}` : '';
  return `I saw you're ${ROLE_VERB[m[1].toLowerCase()]} ${m[2].trim()}${role}.`;
}

function whyLine(r: Roles, short = false): string {
  if (!r.why) return '';
  const role = roleWhy(r.why, short)?.replace(r.door ? ` ${r.door} ` : '\u0000', ' it ').replace(r.door ? ` ${r.door}.` : '\u0000', ' it.');
  if (role) return role;
  return /^(submitted|judged|hosted|organi[sz]ed|mentored|won|built|attended|spoke|ran|led)\b/i.test(r.why) ? `I saw that you ${lowerFirst(r.why)}.` : `${r.why}.`;
}

/** The sender's own profile as plain third-person sentences, from the graph. */
function profileSentences(a: DraftArgs, r: Roles): string[] {
  const m = a.facts?.me;
  const out: string[] = [];
  if (!m) return out;
  // Prefer a project built with the recipient: the reader knows who forwards the blurb.
  const p = m.projects.find((x) => x.partner === r.rf) ?? m.projects[0];
  const parts = [p ? `has built ${p.title}${p.partner ? ` with ${p.partner}` : ''}` : null, m.eventCount > 1 ? `has been at ${m.eventCount} hackathons and events` : null].filter(Boolean);
  if (parts.length) out.push(`${a.me.name} ${parts.join(' and ')}${m.hereNow ? ` and is at ${m.hereNow} now` : ''}.`);
  else if (m.hereNow) out.push(`${a.me.name} is at ${m.hereNow} now.`);
  return out;
}

const fit = (cap: number, ...variants: string[]) => variants.find((v) => v.length <= cap) ?? variants[variants.length - 1].slice(0, cap - 1).trimEnd() + '…';

/** Plain-code draft used when the model's text breaks a rule. Same three beats as the model is asked for: the ask, why this person, shared history. */
function template(a: DraftArgs, r: Roles): { subject: string | null; body: string; blurb: string } {
  const { facts, sf, rf, about, af, door } = r;
  const ch = a.channel;
  const cap = ch === 'imessage' ? 160 : ch === 'x' ? 140 : ch === 'instagram' ? 200 : ch === 'linkedin' ? 300 : 4000;
  const ask = askLine(r, false);
  const how = about ? clause(facts.toAbout) : '';
  const howShort = about ? clause(facts.toAbout, false) : '';
  const mine = clause(facts.meTo);
  const mineShort = clause(facts.meTo, false);
  const cap1 = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  let body: string;
  let subject: string | null = null;
  if (about) {
    const b2 = (c: string) => (c ? `You and ${af} ${c}.` : '');
    const b3 = (c: string) => (c ? `You and I ${c}.` : '');
    // compact: "You built Red String with David, and we built Bin Buddy." keeps both histories in fewer characters
    const tp = facts.toAbout.projects[0], mp = facts.meTo.projects[0];
    const both = tp && mp ? `You built ${tp} with ${af}, and we built ${mp}.` : '';
    const askShort = cap1(ask).replace(/^Could you introduce me to/, 'Could you intro me to');
    if (ch === 'imessage') body = fit(cap, `Hey ${rf}, it's ${sf}. ${cap1(ask)} ${b2(howShort)} ${b3(mineShort)}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf}. ${cap1(ask)} ${both}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf}. ${askShort} ${both}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf}. ${cap1(ask)} ${b2(howShort)}`.trim(), `Hey ${rf}, it's ${sf}. ${cap1(ask)}`);
    else if (ch === 'x') body = fit(cap, `${rf}, ${sf} here. ${cap1(ask)} ${b2(howShort)}`.trim(), `${rf}, ${sf} here. ${cap1(ask)}`);
    // LinkedIn: a short professional note (a connection note holds 300 characters)
    else if (ch === 'linkedin') body = fit(cap, `Hi ${rf}, I hope you're well. ${cap1(ask)} ${b2(howShort)} ${b3(mineShort)} Thank you!`.replace(/\s+/g, ' ').trim(), `Hi ${rf}, I hope you're well. ${cap1(ask)} ${b2(howShort)} Thank you!`.replace(/\s+/g, ' ').trim(), `Hi ${rf}, ${cap1(ask)} Thank you!`);
    else if (ch === 'instagram') body = fit(cap, `Hey ${rf}, it's ${sf} 🙂 ${cap1(ask)} ${howShort ? `You and ${af} ${howShort}, and ` : ''}${mineShort ? `you and I ${mineShort}, so you're the right person to ask.` : howShort ? "so you're the right person to ask." : ''}`.replace(/,? and (?=you and I)/, ', and ').trim(), `Hey ${rf}, it's ${sf} 🙂 ${cap1(ask)} ${howShort ? `You and ${af} ${howShort}, so you're the right person to ask.` : ''}`.trim(), `Hey ${rf}, it's ${sf} 🙂 ${cap1(ask)}`);
    else {
      subject = `Intro to ${about.name}${door ? ` (${door})` : ''}?`;
      body = [`Hi ${rf},`, '', `I'd love your help with an introduction: ${ask}${door ? ` I'm looking at ${door} and would like to hear from ${about.name} about it.` : ''}`, how ? `You and ${af} ${how}, which is why you're the person I'm asking.` : '', mine ? `You and I ${mine}, so I hope it's a fair ask.` : '', 'I put a two-line blurb below you can forward.', '', 'Thanks,', sf].filter((x, i, arr) => x !== '' || (arr[i - 1] !== '' && i > 0)).join('\n');
    }
  } else {
    const why = whyLine(r);
    const tail = a.company?.tier === 'outside' || r.purpose ? '' : mineShort ? `We ${mineShort}.` : door && (r.doorKind === 'company' || r.doorKind === 'niche') && facts.meTo.events.length ? `We were both at ${facts.meTo.events.join(' and ')}.` : '';
    const last = facts.meTo.latest;
    const team = r.purpose?.kind === 'team' ? `Want to team up${r.purpose.event ? ` for ${r.purpose.event}` : ''}?`
      : r.purpose?.kind === 'meet' ? `I'd like to introduce myself${last ? `: we're both at ${last.name}` : ''}. Would you be open to a quick chat?` : null;
    const hello = team ? `${team}${r.purpose?.kind === 'team' && mineShort ? ` We ${mineShort}.` : ''}` : last ? (a.channel === 'x' ? `We were both at ${last.name}${when(last.date) ? ` (${when(last.date)})` : ''}, how are you?` : `Want to catch up? We were both at ${last.name}${when(last.date) ? ` (${when(last.date)})` : ''}.`) : 'Want to catch up?';
    const core = door ? cap1(ask) : hello;
    const whyShort = whyLine(r, true);
    if (ch === 'imessage') body = fit(cap, `Hey ${rf}, it's ${sf}. ${core} ${door ? why : ''} ${tail}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf}. ${core} ${door ? why : ''}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf}. ${core} ${door ? whyShort : ''} ${tail}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf}. ${core} ${door ? whyShort : ''}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf}. ${core}`);
    else if (ch === 'x') body = fit(cap, `${rf}, ${sf} here. ${core} ${tail}`.replace(/\s+/g, ' ').trim(), `${rf}, ${sf} here. ${core}`, `${rf}, ${sf} here. ${door ? cap1(ask) : 'How are you?'}`);
    else if (ch === 'linkedin') body = fit(cap, `Hi ${rf}, I hope you're well. ${core} ${door ? why : ''} ${tail} Thank you!`.replace(/\s+/g, ' ').trim(), `Hi ${rf}, I hope you're well. ${core} ${door ? whyShort : ''} Thank you!`.replace(/\s+/g, ' ').trim(), `Hi ${rf}, ${core} Thank you!`);
    else if (ch === 'instagram') body = fit(cap, `Hey ${rf}, it's ${sf} 🙂 ${core} ${door ? why : ''} ${tail}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf} 🙂 ${core} ${door ? why : ''}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf} 🙂 ${core} ${tail}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf} 🙂 ${core}`);
    else {
      subject = door ? `${door}: a quick question` : r.purpose?.kind === 'team' ? `Team up${r.purpose.event ? ` for ${r.purpose.event}` : ''}?` : r.purpose?.kind === 'meet' ? `Hello from ${sf}` : 'Catching up';
      body = [`Hi ${rf},`, '', `${core}`, door && why ? why : '', tail, '', 'Thanks,', sf].filter((x, i, arr) => x !== '' || (arr[i - 1] !== '' && i > 0)).join('\n');
    }
  }
  const prof = profileSentences(a, r);
  let own = about ? sentence(sf, af!, facts.meAbout) : sentence(sf, rf, facts.meTo);
  // The blurb describes the sender for whoever it is forwarded to, strongest evidence first: the
  // profile line (a project built with the recipient when there is one), then the shared history only
  // when the profile has not already named it (a shared project beats being at the same events).
  if (prof.length && [...facts.meTo.projects, ...facts.meAbout.projects].some((t) => prof[0].includes(t))) own = about && !facts.meAbout.projects.some((t) => prof[0].includes(t)) ? own : '';
  const blurb = [...prof, own ? `${own}.` : '', askLine(r, true)].filter(Boolean).join(' ');
  return { subject, body, blurb };
}

const FILLER = /so i figured|figured i'?d ask|figured i would ask|i figured|which is how i know|how i know your name/i;
const BAD_ROLE = /\bthe (?:recipient|sender)\b|the person (?:making|doing) (?:this|the) intro|\bwith them\b|\bthe intro person\b|\bthe person (?:receiving|reading)\b|\b(?:with|to|for) you\b/i;
const FEELING = /thinking about|been thinking|how much fun|miss(?:ed)? |would love|hope you|on my mind|good run|fun build|comes to mind|was fun|great to|fun time|good times|memor|nostalg|what you(?:'re| are) (?:working|up)/i;

const PRONOUN = /\b(?:he|she|him|her|his|hers|himself|herself)\b/i;
const INVENTED = /\byou(?:'re| are)? (?:know|knows)\b.*\bwell\b|\byou know\b[^.?!]*\bwell\b|\byou(?:'re| are) (?:great|good|so good|amazing|the best|an expert|experienced)\b|\bi'?ve heard\b|\bi (?:love|admire|really like)\b|\bbig fan\b|\bi'?m a fan\b|\bknow (?:hackathons?|the scene|this stuff) (?:well|inside out)\b/i;

const sentencesOf = (t: string) => t.split(/(?<=[.!?])\s+|\n+/).filter(Boolean);

/** Returns why a model draft breaks a rule, or null when it is fine. */
export function roleProblem(a: DraftArgs, body: string, blurb: string): string | null {
  const r = roles(a);
  const { facts, sf, rf, about, af, door } = r;
  const lowB = body.toLowerCase(), lowBl = blurb.toLowerCase();
  if (BAD_ROLE.test(body) || BAD_ROLE.test(blurb)) return 'role words';
  if (PRONOUN.test(body) || PRONOUN.test(blurb)) return 'gendered pronoun';
  if (INVENTED.test(body) || INVENTED.test(blurb)) return 'claim not in the facts';
  if (/\b(?:they|them)\b/i.test(blurb)) return 'blurb says they/them';
  // Filler is fine when its sentence states a real shared fact ("you and I built X, so I figured you're the one to ask").
  const items = [...allItems(facts.meTo), ...allItems(facts.toAbout), ...allItems(facts.meAbout)].map((x) => x.toLowerCase());
  for (const sn of sentencesOf(body)) if (FILLER.test(sn) && !items.some((x) => sn.toLowerCase().includes(x))) return 'filler';
  if (FEELING.test(body) || FEELING.test(blurb)) return 'invented feeling';
  // A project named in the text must be one the pair really shares (the model also sees other people's projects in the evidence).
  const allowed = [...allItems(facts.meTo), ...allItems(facts.toAbout), ...allItems(facts.meAbout)].map((x) => x.toLowerCase());
  for (const ev of a.evidence) for (const t of ev.matchAll(/"([^"]{3,})"/g)) {
    const title = t[1].toLowerCase();
    if (!allowed.includes(title) && (lowB.includes(title) || lowBl.includes(title))) return `project "${t[1]}" is not shared by the people named`;
  }
  // Greeting: the first name after hey/hi/hello must be the recipient's.
  const g = body.match(/^\s*(?:hey|hi|hello|yo|dear)\b[\s,!]*([\p{L}][\p{L}'’-]*)/iu);
  if (g) {
    const named = g[1].toLowerCase();
    if (named !== rf.split(/\s+/)[0].toLowerCase() && !['there', 'again'].includes(named)) return `greeting names ${g[1]}`;
  } else if (/^\s*(?:hey|hi|hello|dear)\b/i.test(body)) return 'greeting without name';
  else if (!lowB.includes(rf.split(/\s+/)[0].toLowerCase())) return 'recipient not greeted';
  const hasAny = (text: string, xs: string[]) => xs.some((x) => text.includes(x.toLowerCase()));
  if (about) {
    if (!lowB.includes(about.name.toLowerCase())) return 'target not named in full';
    if (door && !lowB.includes(door.toLowerCase())) return 'door not named';
    if (!lowBl.includes(sf.toLowerCase())) return 'blurb does not name the sender';
    if (door && !lowBl.includes(door.toLowerCase())) return 'blurb leaves out the door';
    // Three beats: how the recipient knows the target, and the real history between sender and recipient.
    if (allItems(facts.toAbout).length && !hasAny(lowB, allItems(facts.toAbout))) return 'message leaves out how the recipient knows the target';
    if (allItems(facts.meTo).length && !hasAny(lowB, allItems(facts.meTo))) return 'message leaves out the history with the recipient';
    if (a.channel === 'gmail' && !/blurb/i.test(body)) return 'email does not offer the blurb';
  } else {
    if (door && !lowB.includes(door.toLowerCase())) return 'door not named';
    if (a.company?.tier === 'outside') {
      if (/\bwe\b|\bour\b|\byou and i\b|\bwe've\b|\bremember\b|\bmet\b|\bknow each other\b/i.test(body)) return 'cold note claims a relationship';
    }
    if (!door && facts.meTo.latest && !lowB.includes(facts.meTo.latest.name.toLowerCase())) return 'hello leaves out the latest shared event';
  }
  // Blurb: a shared project or event may only sit in a sentence with people it really belongs to.
  const ownItems = allItems(about ? facts.meAbout : facts.meTo);
  if (ownItems.length && !hasAny(lowBl, ownItems)) return 'blurb leaves out the real shared history';
  if (!ownItems.length && /no shared history|no introduction|no record/i.test(blurb)) return 'blurb talks about missing history';
  const pairs: { item: string; people: Set<string>[] }[] = [];
  const add = (f: PairFacts, p: [string, string]) => { for (const x of allItems(f)) { const k = x.toLowerCase(); let e = pairs.find((q) => q.item === k); if (!e) pairs.push((e = { item: k, people: [] })); e.people.push(new Set(p)); } };
  add(facts.meTo, ['me', 'to']); add(facts.toAbout, ['to', 'about']); add(facts.meAbout, ['me', 'about']);
  const names: [string, string[]][] = [['me', [sf, a.me.name]], ['to', [rf]], ...(about ? [['about', [af!, about.name]] as [string, string[]]] : [])];
  const named = (t: string) => new Set(names.filter(([, ns]) => ns.some((n) => new RegExp(`(?<![\\p{L}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'iu').test(t))).map(([k]) => k));
  for (const sn of sentencesOf(blurb)) {
    const low = sn.toLowerCase();
    const m = named(sn);
    for (const e of pairs) {
      if (e.item === (door ?? '').toLowerCase() || !low.includes(e.item)) continue;
      if (![...e.people].some((p) => [...m].every((k) => p.has(k)))) return `blurb pairs "${e.item}" with the wrong person`;
    }
  }
  return null;
}

/** Acquaintance tier (shared event only): fixed, facts-only wording. Present tense only when the sender is at that event now. */
function acquaintanceCompanyDraft(a: DraftArgs, r: Roles): Draft {
  const { facts, sf, rf, door } = r;
  const ev = facts.meTo.events[0] ?? facts.meTo.latest?.name ?? null;
  const now = !!ev && facts.me?.hereNow === ev;
  const shared = ev ? (now ? `I'm at ${ev} right now.` : `We were both at ${ev}.`) : '';
  const ask = `I'm interested in working at ${door}. Could you tell me how the team hires, or who I should talk to?`;
  const ch = a.channel;
  const cap = ch === 'imessage' ? 160 : ch === 'x' ? 140 : ch === 'instagram' ? 200 : ch === 'linkedin' ? 300 : 4000;
  let body: string, subject: string | null = null;
  if (ch === 'gmail') { subject = `Working at ${door}?`; body = [`Hi ${rf},`, '', [`It's ${sf}.`, shared, ask].filter(Boolean).join(' '), '', 'Thanks,', sf].join('\n'); }
  else if (ch === 'linkedin') body = fit(cap, `Hi ${rf}, I hope you're well. ${shared} ${ask} Thank you!`.replace(/\s+/g, ' '), `Hi ${rf}, ${ask} Thank you!`);
  else body = fit(cap, `Hey ${rf}, it's ${sf}. ${shared} ${ask}`.replace(/\s+/g, ' '), `Hey ${rf}, it's ${sf}. ${shared} ${ask}`.replace(/\s+/g, ' '), `Hey ${rf}, it's ${sf}. ${ask}`, `Hey ${rf}, it's ${sf}. Could you tell me how ${door} hires?`);
  return { channel: ch, subject, body, blurb: [`${a.me.name} is interested in working at ${door}.`, ev ? (now ? `${sf} is at ${ev} now.` : `${sf} and ${rf} were both at ${ev}.`) : ''].filter(Boolean).join(' ') };
}

/** Hard limit on the model for one draft; past it the code template is used. */
const MODEL_BUDGET_MS = 3000;

/**
 * Writes a draft. Chat channels (iMessage, Instagram, X) are short enough that their wording is fully
 * determined by the facts, so they are built in code, instantly. Email keeps the fast model for its
 * middle (the ask, why this person, the shared history): the greeting, subject, sign-off and blurb
 * are code. `onPartial` receives the growing email while the model streams; the returned draft is
 * final and has passed the role guards (else it is the code template).
 */
export async function draftMessage(a: DraftArgs, model: ModelCall = defaultModel, onPartial?: (d: Draft) => void): Promise<Draft> {
  const r = roles(a);
  if (a.company?.tier === 'acquaintance' && a.target.kind === 'company' && r.door && !r.about) return { ...acquaintanceCompanyDraft(a, r), source: 'code' };
  const t = template(a, r);
  if (a.channel !== 'gmail') return { channel: a.channel, subject: null, body: t.body, blurb: t.blurb, source: 'code' };
  const { facts, sf, rf, about, af, door } = r;
  const subject = t.subject || (about ? `Intro to ${about.name}?` : 'Catching up');
  const head = `Hi ${rf},\n\n`;
  const tail = `${about ? '\n\nI put a two-line blurb below you can forward.' : ''}\n\nThanks,\n${sf}`;
  const blurb = t.blurb;
  const tier = a.company?.tier;
  // Whatever the model writes, keep only the middle: drop a greeting or sign-off it added anyway.
  const middleOf = (raw: string) => raw.replace(/^\s*(?:subject:.*\n+)?(?:body:\s*)?/i, '').replace(/^\s*(?:hi|hey|hello|dear)\b[^\n]*\n+/i, '').replace(/\n+\s*(?:thanks|thank you|best|cheers)\b[\s\S]*$/i, '').replace(/\n*(?:i put a two-line blurb|blurb:)[\s\S]*$/i, '').trim();
  // The model polishes the code-built middle: same names, facts and question, nothing added.
  const cap1 = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  const how = about ? clause(facts.toAbout) : '', mine = clause(facts.meTo);
  const base = about
    ? [`${cap1(askLine(r, false))}`, how ? `You and ${af} ${how}, so you are the person I am asking.` : '', mine ? `You and I ${mine}.` : ''].filter(Boolean).join(' ')
    : middleOf(t.body).replace(/\n+/g, ' ');
  const system = [
    `You polish the middle of a short email from ${sf} to ${rf}, written as ${sf} in first person. You get a correct but stiff draft of it; rewrite it as two to four plain, natural sentences.`,
    'Keep every name, project, event, company and the question exactly as given, and keep each fact with the same people ("you and David built X" stays about you and David; "you and I" stays about you and I). Add nothing: no new reasons, plans, places, praise or feelings.',
    'No greeting, no sign-off, no subject, no blurb, no quotes. Banned: "hope", "love", "would love", "thinking about", "fun", "great", "excited", "big fan", "know your work", "well", "I\'ve heard", "figured", "reaching out", "coffee", "the recipient", "the sender", "with you", "to you", "for you", "seem". Never write he, she, him, her, his, hers, they or them for a person (write "David\'s view", never "his view"), and never name the sender or the recipient in the third person: use "I", "you", "we" and first names of others.',
    tier === 'outside' ? 'This is a cold note: no "we", "our", "you and I", "met" or shared history.' : '',
  ].filter(Boolean).join(' ');
  const user = JSON.stringify({ draft: base, recipient: rf, introduceTo: about ? about.name : null, door });
  const draft = (middle: string): Draft => ({ channel: 'gmail', subject, body: `${head}${middle}${tail}`, blurb });
  let raw = '';
  let shown = 0;
  const onDelta = onPartial ? (d: string) => { raw += d; const m = middleOf(raw); if (m.length > shown) { shown = m.length; onPartial(draft(m)); } } : undefined;
  onPartial?.(draft(''));
  let out = '';
  try {
    out = await Promise.race([model(system, user, onDelta), new Promise<string>((_, rej) => setTimeout(() => rej(new Error('draft model timeout')), MODEL_BUDGET_MS))]);
  } catch { /* slow or unavailable: the template below */ }
  const middle = middleOf(out);
  const d = draft(middle);
  const why = middle ? roleProblem(a, d.body, blurb) : 'empty';
  if (process.env.DRAFT_DEBUG && why) console.error('draft rejected:', why, JSON.stringify({ body: d.body }));
  if (!why) return { ...d, source: 'model' };
  // The plain code wording the model was polishing, when it passes the same guards; else the full template.
  const plain = draft(base);
  if (base && !roleProblem(a, plain.body, blurb)) return { ...plain, source: 'template' };
  return { channel: 'gmail', subject: t.subject || subject, body: t.body, blurb: t.blurb, source: 'template' };
}
