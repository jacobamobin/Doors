import { sharedHistory } from './graph';
import { HERE_NOW } from './db';
import { torontoDate } from './cityq';
import { frontier } from './llm';
import type { Graph, NodeRef, Person } from './types';

export type Channel = 'imessage' | 'instagram' | 'x' | 'gmail';

export function pickChannel(p: Person, mode: 'in' | 'hired'): Channel {
  if (mode === 'hired' && p.email) return 'gmail';
  if (p.x) return 'x';
  if (p.instagram) return 'instagram';
  if (p.email) return 'gmail';
  return 'imessage';
}

export interface Draft { channel: Channel; subject: string | null; body: string; blurb: string }

export interface DraftArgs {
  me: Person; to: Person; about: Person | null; target: NodeRef; targetName: string;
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
export type ModelCall = (system: string, user: string) => Promise<string>;

const defaultModel: ModelCall = async (system, user) => {
  const r = (await frontier().chat.completions.create({
    model: process.env.OPENROUTER_MODEL ?? 'anthropic/claude-sonnet-5.5', temperature: 0.4, max_tokens: 1500, reasoning: { effort: 'low' },
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  } as never)) as { choices: { message?: { content?: string | null } }[] };
  return r.choices[0]?.message?.content ?? '';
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
  return { facts, sf, rf, about, af: about ? firstOf(about) : null, door, doorKind, why, company: a.company };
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
    return about ? `${sf} wants to meet ${af}.` : `${sf} would like to catch up with ${rf}.`;
  }
  if (about) return `could you introduce me to ${about.name}${door ? ` for ${door}` : ''}?`;
  if (door) return doorKind === 'place' ? `could you tell me what working at ${door} is like?` : `could you tell me about ${door}, or help me get in?`;
  return 'want to catch up?';
}

function whyLine(r: Roles): string {
  if (!r.why) return '';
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
  const cap = ch === 'imessage' ? 160 : ch === 'x' ? 140 : ch === 'instagram' ? 200 : 4000;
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
    if (ch === 'imessage') body = fit(cap, `Hey ${rf}, it's ${sf}. ${cap1(ask)} ${b2(howShort)} ${b3(mineShort)}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf}. ${cap1(ask)} ${b2(howShort)}`.trim(), `Hey ${rf}, it's ${sf}. ${cap1(ask)}`);
    else if (ch === 'x') body = fit(cap, `${rf}, ${sf} here. ${cap1(ask)} ${b2(howShort)}`.trim(), `${rf}, ${sf} here. ${cap1(ask)}`);
    else if (ch === 'instagram') body = fit(cap, `Hey ${rf}, it's ${sf} 🙂 ${cap1(ask)} ${howShort ? `You and ${af} ${howShort}, and ` : ''}${mineShort ? `you and I ${mineShort}, so you're the right person to ask.` : howShort ? "so you're the right person to ask." : ''}`.replace(/,? and (?=you and I)/, ', and ').trim(), `Hey ${rf}, it's ${sf} 🙂 ${cap1(ask)} ${howShort ? `You and ${af} ${howShort}, so you're the right person to ask.` : ''}`.trim(), `Hey ${rf}, it's ${sf} 🙂 ${cap1(ask)}`);
    else {
      subject = `Intro to ${about.name}${door ? ` (${door})` : ''}?`;
      body = [`Hi ${rf},`, '', `I'd love your help with an introduction: ${ask}${door ? ` I'm looking at ${door} and would like to hear from ${about.name} about it.` : ''}`, how ? `You and ${af} ${how}, which is why you're the person I'm asking.` : '', mine ? `You and I ${mine}, so I hope it's a fair ask.` : '', 'I put a two-line blurb below you can forward.', '', 'Thanks,', sf].filter((x, i, arr) => x !== '' || (arr[i - 1] !== '' && i > 0)).join('\n');
    }
  } else {
    const why = whyLine(r);
    const tail = a.company?.tier === 'outside' ? '' : mineShort ? `We ${mineShort}.` : door && (r.doorKind === 'company' || r.doorKind === 'niche') && facts.meTo.events.length ? `We were both at ${facts.meTo.events.join(' and ')}.` : '';
    const last = facts.meTo.latest;
    const hello = last ? `We were both at ${last.name}${when(last.date) ? ` (${when(last.date)})` : ''}, ${a.channel === 'x' ? 'how are you?' : 'would be good to catch up.'}` : 'Would be good to catch up.';
    const core = door ? cap1(ask) : hello;
    if (ch === 'imessage') body = fit(cap, `Hey ${rf}, it's ${sf}. ${core} ${door ? why : ''} ${tail}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf}. ${core} ${door ? why : ''}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf}. ${core}`);
    else if (ch === 'x') body = fit(cap, `${rf}, ${sf} here. ${core}`, `${rf}, ${sf} here. ${door ? cap1(ask) : 'How are you?'}`);
    else if (ch === 'instagram') body = fit(cap, `Hey ${rf}, it's ${sf} 🙂 ${core} ${door ? why : ''}`.replace(/\s+/g, ' ').trim(), `Hey ${rf}, it's ${sf} 🙂 ${core}`);
    else {
      subject = door ? `${door}: a quick question` : 'Catching up';
      body = [`Hi ${rf},`, '', `${core}`, door && why ? why : '', tail, '', 'Thanks,', sf].filter((x, i, arr) => x !== '' || (arr[i - 1] !== '' && i > 0)).join('\n');
    }
  }
  const prof = profileSentences(a, r);
  let own = about ? sentence(sf, af!, facts.meAbout) : sentence(sf, rf, facts.meTo);
  // The profile line already names the shared project: do not say it twice.
  if (!about && prof.length && facts.meTo.projects.some((t) => prof[0].includes(t))) own = facts.meTo.events.length ? `${sf} and ${rf} were both at ${facts.meTo.events.join(' and ')}` : '';
  const blurb = about
    ? [...prof, own ? `${own}.` : '', askLine(r, true)].filter(Boolean).join(' ')
    : [`${a.me.name} is reaching out to ${rf}.`, own ? `${own}.` : '', askLine(r, true)].filter(Boolean).join(' ');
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
  const cap = ch === 'imessage' ? 160 : ch === 'x' ? 140 : ch === 'instagram' ? 200 : 4000;
  let body: string, subject: string | null = null;
  if (ch === 'gmail') { subject = `Working at ${door}?`; body = [`Hi ${rf},`, '', [`It's ${sf}.`, shared, ask].filter(Boolean).join(' '), '', 'Thanks,', sf].join('\n'); }
  else body = fit(cap, `Hey ${rf}, it's ${sf}. ${shared} ${ask}`.replace(/\s+/g, ' '), `Hey ${rf}, it's ${sf}. ${shared} ${ask}`.replace(/\s+/g, ' '), `Hey ${rf}, it's ${sf}. ${ask}`, `Hey ${rf}, it's ${sf}. Could you tell me how ${door} hires?`);
  return { channel: ch, subject, body, blurb: [`${a.me.name} is interested in working at ${door}.`, ev ? (now ? `${sf} is at ${ev} now.` : `${sf} and ${rf} were both at ${ev}.`) : ''].filter(Boolean).join(' ') };
}

export async function draftMessage(a: DraftArgs, model: ModelCall = defaultModel): Promise<Draft> {
  const chat = a.channel !== 'gmail';
  const r = roles(a);
  if (a.company?.tier === 'acquaintance' && a.target.kind === 'company' && r.door && !r.about) return acquaintanceCompanyDraft(a, r);
  const { facts, sf, rf, about, af, door } = r;
  const voice: Record<string, string> = {
    imessage: 'Channel is iMessage: at most 160 characters including the greeting. Casual and short, like a text to a friend: "Hey Aathithya, it\'s Jacob." Relaxed punctuation is fine but names of people, events, projects and places keep capital letters. No emoji.',
    instagram: 'Channel is an Instagram DM: at most 200 characters including the greeting. Friendly and warm, a little longer than a text, at most one emoji.',
    x: 'Channel is an X DM: at most 140 characters including the greeting. The shortest and most direct of all: first name, one tight ask, one fact. No emoji, no hashtags.',
    gmail: 'Channel is email: a short subject, "Hi <recipient first name>,", full sentences, 4-6 short lines, and a sign-off with the sender first name. For an introduction, say near the end that a short blurb is below that they can forward.',
  };
  const system = [
    'You write as the sender, in first person. Natural, specific, never corporate. No "I hope this message finds you well", no empty filler. A clause like "so I figured you were the one to ask" is fine only when it follows a real fact.',
    'Roles are fixed. "body" is the message sent TO the recipient (first name in the JSON). It starts with a greeting using the recipient\'s first name, never anyone else\'s. Every message has three beats: (1) the ask; (2) why the recipient is the right person; (3) one line of real shared history between the sender and the recipient, using names. With introduceTo set, (1) asks the recipient to introduce the sender to that person: full name, and the door when given; (2) is how the recipient knows that person (recipientAndTarget). With introduceTo null and a door, (1) asks the recipient about the door (or to help get in), (2) is whyThisPerson when given (rephrase it as what you saw they did), and there is no introduction. With neither door nor introduceTo, it is a plain hello that mentions the latestSharedEvent by name and date.',
    'The blurb is ABOUT the sender, third person, two or three sentences, for introduceTo to read after the recipient forwards it (when introduceTo is null, it is a short note about the sender for the recipient). It must tell the reader who the sender is and why to say yes: use senderProfile sentences (what the sender built, how many events, where they are now), then senderAndTarget when present, then, when introduceTo is null, senderAndRecipient by name, then the ask in one line (the "blurbAsk" given). Do not invent anything; no feelings. When senderProfile already names a project built with the recipient, do not repeat it in another sentence.',
    'Facts are labelled by the pair of people they are about. In the body you may use senderAndRecipient and recipientAndTarget. In the blurb you may use senderProfile, senderAndTarget (or senderAndRecipient when introduceTo is null) and blurbAsk only. Never move a fact to a different pair; name the two people ("Jacob and Isabella built X together"), never "them", "the recipient", "the sender" or "the person making this intro". Never write "they" or "them" for a named person.',
    'Being at the same event is not building something together; never claim shared work, plans or feelings not in the facts (no "been thinking about", "how fun", "would love"). No small talk about what they are up to.',
    voice[a.channel],
    chat ? 'No subject line.' : '',
    'Never use he, she, him, her, his or hers for anyone: use the first name ("with Isabella", never "with her"). Never assert anything about the recipient or target that is not a labelled fact: no "you know X well", "you\'re great at", "I\'ve heard", "I love", "big fan". Write only in first person from the sender ("I", "we"); never narrate "Jacob and Ricky were both at..." about the sender and recipient, and never explain how you know their name. Never say anyone has agreed or is passing the intro along; this is a request.',
    'When jobTier is set the sender wants a job at the door company (when doorKind is topic, the sender is getting into that topic and wants to talk to people in it; there is no job ask). teammate: they built something together, so ask directly for a referral and what the team is like. acquaintance: they only shared an event, so keep it lighter: ask what the company is like and who to talk to. oneHop: ask the recipient to introduce the sender to introduceTo, saying how the recipient knows them. outside: a short cold note with no claimed relationship at all (no "we", no shared history); cite only whyThisPerson as the one public fact.',
    'Reply as JSON: {"subject": string|null, "body": string, "blurb": string}. This is a draft; never claim it was sent.',
  ].filter(Boolean).join(' ');
  const user = JSON.stringify({
    sender: { first: sf, full: a.me.name },
    recipient: { first: rf },
    introduceTo: about ? { first: af, full: about.name } : null,
    door, doorKind: door ? (a.target.kind === 'niche' ? 'topic' : a.target.kind === 'place' || a.target.kind === 'company' ? 'company' : 'event') : null,
    jobTier: a.company?.tier ?? null,
    goal: askLine(r, false),
    senderAndRecipient: sentence(sf, rf, facts.meTo) || null,
    recipientAndTarget: about ? sentence(rf, af!, facts.toAbout) || null : null,
    senderAndTarget: about ? sentence(sf, af!, facts.meAbout) || null : null,
    senderProfile: profileSentences(a, r),
    blurbAsk: askLine(r, true),
    whyThisPerson: about ? null : r.why,
    latestSharedEvent: !about && !door && facts.meTo.latest ? { name: facts.meTo.latest.name, date: when(facts.meTo.latest.date) || null } : null,
    evidence: a.evidence.slice(0, 5), channel: a.channel,
  });
  const cap = a.channel === 'imessage' ? 160 : a.channel === 'x' ? 140 : 200;
  let body = '', blurb = '', subject: string | null = null, ok = false;
  // One retry when the model returns nothing usable or breaks a rule, then the code template.
  const started = Date.now();
  const BUDGET_MS = [6000, 4000];
  for (let attempt = 0; attempt < 2 && !ok; attempt++) {
    const left = 10_000 - (Date.now() - started);
    if (left < 1500) break;
    let j: { subject?: string | null; body?: string; blurb?: string } = {};
    try {
      const rawOut = await Promise.race([model(system, user), new Promise<string>((_, rej) => setTimeout(() => rej(new Error('draft model timeout')), Math.min(BUDGET_MS[attempt], left)))]);
      try { const m = rawOut.match(/\{[\s\S]*\}/); j = JSON.parse(m ? m[0] : rawOut); } catch { /* not JSON */ }
    } catch { /* model unavailable */ }
    body = (j.body ?? '').trim(); blurb = (j.blurb ?? '').trim(); subject = j.subject?.trim() || null;
    const why = body && blurb ? (chat && body.length > cap ? 'too long' : roleProblem(a, body, blurb)) : 'empty';
    if (process.env.DRAFT_DEBUG && why) console.error('draft rejected:', why, JSON.stringify({ body, blurb }));
    ok = !why;
  }
  if (!ok || !body.trim() || !blurb.trim()) { const t = template(a, r); body = t.body; blurb = t.blurb; subject = t.subject; }
  return { channel: a.channel, subject: chat ? null : (subject || (about ? `Intro to ${about.name}?` : 'Catching up')), body, blurb };
}
