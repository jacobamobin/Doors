import { sharedHistory } from './graph';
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
}

/** Shared history between two specific people. */
export interface PairFacts { projects: string[]; events: string[] }
export interface DraftFacts { meTo: PairFacts; toAbout: PairFacts; meAbout: PairFacts }

const pair = (g: Graph, a: string, b: string): PairFacts => {
  if (!a || !b || a === b) return { projects: [], events: [] };
  const h = sharedHistory(g, a, b);
  return { projects: h.projects.map((p) => p.title).slice(0, 2), events: h.events.map((e) => e.name).slice(0, 2) };
};
/** Who shares what with whom, kept apart so a draft can never pair a project with the wrong person. */
export function draftFacts(g: Graph, meId: string, toId: string, aboutId: string | null): DraftFacts {
  return { meTo: pair(g, meId, toId), toAbout: aboutId ? pair(g, toId, aboutId) : { projects: [], events: [] }, meAbout: aboutId ? pair(g, meId, aboutId) : { projects: [], events: [] } };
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
    ...h.events.map((e) => `we were both at ${e.name}${e.startsAt ? ` (${e.startsAt.slice(0, 10)})` : ''}`),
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
const sentence = (x: string, y: string, f: PairFacts): string => {
  const parts = [...f.projects.map((t) => `built "${t}" together`), ...(f.events.length ? [`were both at ${f.events.join(' and ')}`] : [])];
  return parts.length ? `${x} and ${y} ${parts.join(' and ')}` : '';
};
const allItems = (f: PairFacts) => [...f.projects, ...f.events];

/** The words used for each person and the facts that belong to each pair, resolved once in code. */
function roles(a: DraftArgs) {
  const facts: DraftFacts = a.facts ?? { meTo: { projects: [], events: [] }, toAbout: { projects: [], events: [] }, meAbout: { projects: [], events: [] } };
  const sf = a.me.name.trim().split(/\s+/)[0] ?? a.me.name;
  const rf = firstOf(a.to);
  const about = a.about && a.about.id !== a.to.id ? a.about : null;
  const door = about ? (a.targetName && a.targetName !== about.name ? a.targetName : null) : (a.target.kind === 'event' ? a.targetName : null);
  return { facts, sf, rf, about, af: about ? firstOf(about) : null, door };
}

/** Plain-code draft used when the model's text breaks a role rule. Every fact is stated with the names of the two people it is about. */
function template(a: DraftArgs, r: ReturnType<typeof roles>): { subject: string | null; body: string; blurb: string } {
  const { facts, sf, rf, about, af, door } = r;
  const cap = a.channel === 'imessage' ? 160 : a.channel === 'x' ? 140 : a.channel === 'instagram' ? 200 : 4000;
  const how = about ? sentence(rf, af!, facts.toAbout) : '';
  const mine = sentence(sf, rf, facts.meTo);
  let body: string;
  if (about) {
    const ask = `I'd like to meet ${about.name}${door ? ` at ${door}` : ''}. Could you introduce us?`;
    const lead = `Hey ${rf}, it's ${sf}.`;
    const full = [lead, how ? `You two ${how.replace(`${rf} and ${af} `, '')}.` : '', ask].filter(Boolean).join(' ');
    body = a.channel === 'gmail' ? `Hi ${rf},\n\nI'd like to meet ${about.name}${door ? ` at ${door}` : ''}.${how ? ` You and ${af} ${how.replace(`${rf} and ${af} `, '')}.` : ''} Would you be open to introducing us?\n\nThanks,\n${sf}` : full.length <= cap ? full : `${lead} ${ask}`.slice(0, cap);
  } else {
    const ask = door ? `Are you going to ${door}?` : `Want to catch up soon?`;
    const full = [`Hey ${rf}, it's ${sf}.`, mine ? `${mine}.` : '', ask].filter(Boolean).join(' ');
    body = a.channel === 'gmail' ? `Hi ${rf},\n\n${mine ? mine + '. ' : ''}${ask}\n\nThanks,\n${sf}` : full.length <= cap ? full : `Hey ${rf}, it's ${sf}. ${ask}`.slice(0, cap);
  }
  const s2 = about ? sentence(sf, af!, facts.meAbout) : mine;
  const blurb = about
    ? `${a.me.name} would like to meet ${about.name}${door ? ` at ${door}` : ''}.${s2 ? ` ${s2}.` : ''} ${rf} is making the intro.`
    : `${a.me.name} would like to connect with ${rf}${door ? ` at ${door}` : ''}.${s2 ? ` ${s2}.` : ''}`;
  return { subject: a.channel === 'gmail' ? (about ? `Intro to ${about.name}?` : 'Catching up') : null, body, blurb };
}

const FILLER = /so i figured|figured i'?d ask|figured i would ask|i figured/i;
const BAD_ROLE = /\bthe (?:recipient|sender)\b|the person (?:making|doing) (?:this|the) intro|\bwith them\b|\bthe intro person\b|\bthe person (?:receiving|reading)\b|\b(?:with|to|for) you\b/i;
const FEELING = /thinking about|been thinking|how much fun|miss(?:ed)? |would love|hope you|on my mind|good run|fun build|comes to mind|was fun|great to|fun time|good times|memor|nostalg|what you(?:'re| are) (?:working|up)/i;

/** Returns why a model draft breaks a role rule, or null when it is fine. */
export function roleProblem(a: DraftArgs, body: string, blurb: string): string | null {
  const r = roles(a);
  const { facts, sf, rf, about, af } = r;
  if (BAD_ROLE.test(body) || BAD_ROLE.test(blurb)) return 'role words';
  if (/\b(?:they|them)\b/i.test(blurb)) return 'blurb says they/them';
  if (FILLER.test(body)) return 'filler';
  if (FEELING.test(body) || FEELING.test(blurb)) return 'invented feeling';
  // Greeting: the first name after hey/hi/hello must be the recipient's.
  const g = body.match(/^\s*(?:hey|hi|hello|yo|dear)\b[\s,]*([\p{L}][\p{L}'’-]*)/iu);
  if (g) {
    const named = g[1].toLowerCase();
    if (named !== rf.split(/\s+/)[0].toLowerCase() && !['there', 'again'].includes(named)) return `greeting names ${g[1]}`;
  } else if (/^\s*(?:hey|hi|hello|dear)\b/i.test(body)) return 'greeting without name';
  else if (!body.toLowerCase().includes(rf.split(/\s+/)[0].toLowerCase())) return 'recipient not greeted';
  if (about) {
    if (!body.toLowerCase().includes(about.name.toLowerCase())) return 'target not named in full';
    if (r.door && !body.toLowerCase().includes(r.door.toLowerCase())) return 'door not named';
    if (!blurb.toLowerCase().includes(sf.toLowerCase())) return 'blurb does not name the sender';
  }
  // Blurb: shared items may only be ones between the sender and the person reading it.
  const ownItems = allItems(about ? facts.meAbout : facts.meTo);
  if (ownItems.length && !ownItems.some((x) => blurb.toLowerCase().includes(x.toLowerCase()))) return 'blurb leaves out the real shared history';
  if (!ownItems.length && /no shared history|no introduction|no record/i.test(blurb)) return 'blurb talks about missing history';
  const own = new Set(allItems(about ? facts.meAbout : facts.meTo).map((x) => x.toLowerCase()));
  const others = about ? [...allItems(facts.meTo), ...allItems(facts.toAbout)] : [...allItems(facts.toAbout)];
  const b = blurb.toLowerCase();
  for (const x of others) if (!own.has(x.toLowerCase()) && x.toLowerCase() !== (r.door ?? '').toLowerCase() && b.includes(x.toLowerCase())) return `blurb pairs "${x}" with the wrong person`;
  return null;
}

export async function draftMessage(a: DraftArgs, model: ModelCall = defaultModel): Promise<Draft> {
  const chat = a.channel !== 'gmail';
  const r = roles(a);
  const { facts, sf, rf, about, af, door } = r;
  const system = [
    'You write as the sender, in first person, the way a friendly person texts: short, natural, casual, specific. No corporate tone, no "I hope this message finds you well", no filler such as "so I figured I\'d ask", no exclamation stacking, no emojis unless the sender would.',
    'Roles are fixed. "body" is the message sent TO the recipient (first name in the JSON). It starts with a greeting using the recipient\'s first name, never anyone else\'s. If introduceTo is set, the body asks the recipient to introduce the sender to that person: name them by full name, say why (the door, when given) and, when recipientAndTarget facts exist, how the recipient knows them (using both first names). "blurb" is two plain sentences the recipient can forward to the introduced person: it is ABOUT the sender, written for introduceTo to read.',
    'Facts are labelled by the pair of people they are about. In the body you may use senderAndRecipient and recipientAndTarget facts. When introduceTo is null there is no introduction: the blurb says, by name, that the sender is reaching out to the recipient and states the senderAndRecipient facts, and the body states them too. In the blurb of an introduction use ONLY senderAndTarget facts (if it is null, say nothing about shared history: just who the sender is and the ask). Never move a fact to a different pair, never invent one, and always name the two people ("Jacob and Isabella built X together"), never "them", "the recipient", "the sender" or "the person making this intro".',
    'Being at the same event is not building something together; never claim shared work, plans or feelings not in the facts (no "been thinking about", "how fun", "would love"). Only the facts given; no small talk about what they are up to.',
    ({ imessage: 'Channel is iMessage: at most 160 characters including the greeting, casual like a text (relaxed punctuation is fine, but keep capital letters on names of people, events, projects and places).', instagram: 'Channel is an Instagram DM: at most 200 characters including the greeting, friendly and light, one emoji at most.', x: 'Channel is an X DM: at most 140 characters including the greeting, brisk and direct, no hashtags.', gmail: 'Channel is email: include a short subject, a "Hi <recipient first name>," line and a sign-off with the sender first name; 4-6 short lines.' } as Record<string, string>)[a.channel],
    chat ? 'No subject line.' : '',
    'Never use gendered pronouns (he, she, him, her): use first names (never "they" or "them" for a named person). Never say anyone has agreed, thought, wants or is passing the intro along; this is a request.',
    'Reply as JSON: {"subject": string|null, "body": string, "blurb": string}. This is a draft; never claim it was sent.',
  ].filter(Boolean).join(' ');
  const user = JSON.stringify({
    sender: { first: sf, full: a.me.name },
    recipient: { first: rf },
    introduceTo: about ? { first: af, full: about.name } : null,
    door,
    goal: about ? `ask ${rf} to introduce ${sf} to ${about.name}${door ? ` for ${door}` : ''}` : `reach out to ${rf}${door ? ` about ${door}` : ''}`,
    senderAndRecipient: sentence(sf, rf, facts.meTo) || null,
    recipientAndTarget: about ? sentence(rf, af!, facts.toAbout) || null : null,
    senderAndTarget: about ? sentence(sf, af!, facts.meAbout) || null : null,
    evidence: a.evidence.slice(0, 5), channel: a.channel,
  });
  let j: { subject?: string | null; body?: string; blurb?: string } = {};
  try {
    const rawOut = await model(system, user);
    try { const m = rawOut.match(/\{[\s\S]*\}/); j = JSON.parse(m ? m[0] : rawOut); } catch { /* not JSON: fall back below */ }
  } catch { /* model unavailable: template */ }
  const cap = a.channel === 'imessage' ? 160 : a.channel === 'x' ? 140 : 200;
  let body = (j.body ?? '').trim(), blurb = (j.blurb ?? '').trim(), subject = j.subject?.trim() || null;
  const why = body && blurb ? roleProblem(a, body, blurb) : 'empty';
  if (process.env.DRAFT_DEBUG && why) console.error('draft rejected:', why, JSON.stringify({ body, blurb }));
  const bad = !body || !blurb || (chat && body.length > cap) || why;
  if (bad) { const t = template(a, r); body = t.body; blurb = t.blurb; subject = t.subject; }
  return { channel: a.channel, subject: chat ? null : (subject || (about ? `Intro to ${about.name}?` : 'Catching up')), body, blurb };
}
