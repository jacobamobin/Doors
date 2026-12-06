// Conversation memory and the person, network and agenda answers built in code.
//  - The client sends the previous answer's people, events and places (`context`) and what is open on screen (`view`: a person page, an
//    event, place or company card). Pronouns and "this event" / "there" are resolved here, in code, before any model runs.
//  - "Show them on the map", "what do they do", "what has X built", "how do I know X", "who are my strongest connections", "how big is my
//    network", "what events am I going to", calendar sync and "when is X" are answered from the session graph, with sources.
import { sql } from './sql';
import { knowsWhy, mutualPeople, networkSize, sharedHistory, TIE_KINDS, visible } from './graph';
import { bestRoute, findPersonLoose } from './connect';
import { torontoRange } from './cityq';
import { passEvidence, passIsTie } from './passrule';
import { isPostPresence } from './social';
import { employmentOf, isLocationLike, rolePhrase } from './employment';
import { atEventCached, computeAgenda, type AtEvent } from './briefing';
import { eventEnded, eventIsOn } from './eventtime';
import type { Answer, Block, Step } from './blocks';
import type { Edge, Graph, NodeRef, Person } from './types';

/** `subject`: the one person an answer was about (a person card, an intro, a route), which "they" means unless the question says "all of them". */
export interface ChatContext { people?: string[]; events?: string[]; places?: string[]; companies?: string[]; subject?: string | null }
export type ViewRef = { kind: 'person' | 'event' | 'place' | 'company'; id: string };

const first = (n: string) => n.split(' ')[0];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const http = (u: string | null | undefined) => (u && /^https?:\/\//.test(u) ? u : null);

// ---------------------------------------------------------------- context out: what an answer was about

/** The people, events, places and companies an answer was about, primary subject first (sent back by the client with the next question). */
export function contextOf(blocks: Block[]): ChatContext {
  const people: string[] = [], events: string[] = [], places: string[] = [], companies: string[] = [];
  const add = (xs: string[], id: string | null | undefined) => { if (id && !xs.includes(id)) xs.push(id); };
  for (const b of blocks) {
    switch (b.type) {
      case 'intro': add(people, b.personId); break;
      case 'path': add(people, b.toId); break;
      case 'people': b.people.forEach((p) => add(people, p.personId)); break;
      case 'door': {
        if (b.door.target.kind === 'company') add(companies, b.door.target.id);
        else if (b.door.target.kind === 'event') add(events, b.door.target.id);
        else if (b.door.target.kind === 'place') add(places, b.door.target.id);
        else if (b.door.target.kind === 'person') add(people, b.door.target.id);
        [...b.door.known, ...b.door.oneHop, ...b.door.outside].slice(0, 12).forEach((r) => add(people, r.personId));
        break;
      }
      case 'event': add(events, b.eventId); break;
      case 'schedule': b.items.forEach((i) => add(events, i.eventId)); break;
      case 'place': add(places, b.placeId); break;
      case 'passes': b.passes.forEach((p) => add(people, p.personId)); break;
      case 'draft': add(people, b.toId); break;
      case 'steps': b.steps.forEach((s) => add(people, s.personId)); break;
      case 'flyTo': if (b.ref.kind === 'person') add(people, b.ref.id); else if (b.ref.kind === 'event') add(events, b.ref.id); else if (b.ref.kind === 'place') add(places, b.ref.id); break;
      case 'minimap': b.refs.forEach((r) => (r.kind === 'person' ? add(people, r.id) : r.kind === 'event' ? add(events, r.id) : add(places, r.id))); break;
      default: break;
    }
  }
  const fly = blocks.filter((b) => b.type === 'flyTo' && b.ref.kind === 'person').map((b) => (b as { ref: NodeRef }).ref.id);
  const intro = blocks.find((b) => b.type === 'intro') as { personId: string } | undefined;
  const paths = blocks.filter((b) => b.type === 'path') as { toId: string }[];
  const drafts = blocks.filter((b) => b.type === 'draft') as { toId: string }[];
  const subject = fly.length === 1 ? fly[0] : intro ? intro.personId : paths.length === 1 ? paths[0].toId : drafts.length === 1 && !people.some((id) => id !== drafts[0].toId) ? drafts[0].toId : people.length === 1 ? people[0] : null;
  if (subject) { const i = people.indexOf(subject); if (i > 0) { people.splice(i, 1); people.unshift(subject); } }
  return { people: people.slice(0, 24), events: events.slice(0, 12), places: places.slice(0, 12), companies: companies.slice(0, 4), subject };
}

// ---------------------------------------------------------------- context in: pronouns to people

const PERSON_SINGLE = /\b(?:he|him|his|himself|she|her|hers|herself|this person|that person|this guy|that guy)\b/i;
const PERSON_ANY = /\b(?:they|them|their|theirs|themselves|those|these|those people|these people|this person|that person|he|him|his|she|her|hers)\b/i;
const PLURAL_ONLY = /\b(?:those|these|all of them|each of them|everyone|both of them|both)\b/i;
const THING = /\b(?:this event|that event|this hackathon|that hackathon|this place|that place|this company|that company|there|here|it)\b/i;

const ORDINAL = /\bthe (first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|last|top) (?:one|person|guy|name|pick)\b|\b(first|second|third|last) one\b/i;
const ORD_INDEX: Record<string, number> = { first: 0, top: 0, '1st': 0, second: 1, '2nd': 1, third: 2, '3rd': 2, fourth: 3, '4th': 3, fifth: 4, '5th': 4 };
const WE_MUTUAL = /\b(?:who do we both know|(?:people|who) (?:we|do we) (?:both )?know|(?:any |our )?mutual(?:s| connections?| friends?| people)?|(?:people|friends|connections) in common)\b(?![^?]*\b(?:with|and)\s+[A-Z])/i;
const WE_KNOW = /\b(?:how (?:do|did) we (?:know each other|meet|connect)|how are we (?:connected|linked|related)|what do we have in common|what(?:'s| is) our (?:connection|link|history))\b/i;

export interface Resolved {
  /** What the pronouns stand for (people first), the chips the rest of the chat sees. */
  refs: (NodeRef | { kind: 'company'; id: string })[];
  /** The question with a single referent's name written in (so fast paths can read it). */
  text: string;
  plural: boolean;
}

/** Replaces a single person's pronouns with their name, fixing the verb ("what do they do" -> "what does Sam Lee do"). */
export function nameInto(text: string, name: string): string {
  let t = text;
  t = t.replace(/\b(do|does|are|is|have|has|were|was)\s+(?:they|he|she)\b/gi, (_m, v: string) => `${({ do: 'does', are: 'is', have: 'has', were: 'was' } as Record<string, string>)[v.toLowerCase()] ?? v} ${name}`);
  t = t.replace(/\b(?:they|he|she)\s+(are|were|have|do|don't|aren't|haven't)\b/gi, (_m, v: string) => `${name} ${({ are: 'is', were: 'was', have: 'has', do: 'does', "don't": "doesn't", "aren't": "isn't", "haven't": "hasn't" } as Record<string, string>)[v.toLowerCase()] ?? v}`);
  t = t.replace(/\b(?:their|his|hers)\b/gi, `${name}'s`);
  t = t.replace(/\bher\b(?=\s+(?!to\b|a\b|an\b|the\b|about\b|on\b|for\b|with\b|at\b|in\b|and\b|or\b|if\b|that\b|what\b)[a-z])/gi, `${name}'s`);
  t = t.replace(/\b(?:they|them|he|him|she|her|this person|that person|this guy|that guy|themselves|himself|herself)\b/gi, name);
  return t;
}

/** "draft them a message", "message him", "text her": a plain draft request to the named person. */
const DRAFT_TO_RE = /^(?:please\s+)?(?:can you\s+)?(?:draft|write|send)\s+(?:them|him|her|this person|that person)\s+(?:an?\s+)?(?:short\s+)?(message|note|dm|email|text|intro(?:duction)?|follow[- ]?up)\b(.*)$|^(?:please\s+)?(?:message|text|email|dm)\s+(?:them|him|her|this person)\b(.*)$/i;

/**
 * Resolves the pronouns in a question. A person page or card opened after the last answer comes first; then the last answer's people
 * (all of them for "them"/"those" when it listed several, the first for "he"/"she"); then what is open on screen.
 */
export function resolveFollowUp(textIn: string, g: Graph, ctx: ChatContext | null | undefined, view: ViewRef | null | undefined, viewFirst = false): Resolved | null {
  const text = textIn.trim();
  const people = (ctx?.people ?? []).filter((id) => id in g.people && id !== g.meId);
  const v = view && (view.kind === 'company' || (view.kind === 'person' ? view.id in g.people : view.kind === 'event' ? view.id in g.events : view.id in g.places)) ? view : null;
  const viewPerson = v?.kind === 'person' && v.id !== g.meId ? v.id : null;
  // "the first one", "the second person", "the last one": a row of the last answer's list, by position
  const ord = ORDINAL.exec(text);
  if (ord && people.length) {
    const w = (ord[1] ?? ord[2]).toLowerCase();
    const i = w === 'last' ? people.length - 1 : (ORD_INDEX[w] ?? -1);
    if (i >= 0 && i < people.length) {
      const id = people[i];
      return { refs: [{ kind: 'person', id }], text: text.replace(ord[0], g.people[id].name).replace(/\s+/g, ' ').trim(), plural: false };
    }
  }
  // "who do we both know", "how are we connected", "mutual connections?": you and the one person in view (or the last answer's subject)
  const one = viewPerson && (viewFirst || !people.length) ? viewPerson : ctx?.subject && people.includes(ctx.subject) ? ctx.subject : people.length === 1 ? people[0] : null;
  if (one && !PERSON_ANY.test(text)) {
    const nm = g.people[one].name;
    const ref = [{ kind: 'person' as const, id: one }];
    if (WE_MUTUAL.test(text) && (/\b(?:we|us|our)\b/i.test(text) || text.split(/\s+/).length <= 4)) return { refs: ref, text: `Mutual connections with ${nm}`, plural: false };
    if (WE_KNOW.test(text)) return { refs: ref, text: `How do I know ${nm}?`, plural: false };
  }
  if (PERSON_ANY.test(text) || PERSON_SINGLE.test(text)) {
    // a company, event or place card opened after the last answer: "what do they do" / "who works there" is about it
    if (v && v.kind !== 'person' && viewFirst && !PERSON_SINGLE.test(text)) return { refs: [v], text, plural: false };
    let ids: string[] = [];
    if (viewPerson && (viewFirst || !people.length)) ids = [viewPerson];
    else if (people.length) {
      const subject = ctx?.subject && people.includes(ctx.subject) ? ctx.subject : null;
      ids = PLURAL_ONLY.test(text) ? people : subject ? [subject] : PERSON_SINGLE.test(text) ? [people[0]] : people;
    }
    else if (viewPerson) ids = [viewPerson];
    // "what do they do" on a company card, with no person in sight: the company
    if (!ids.length && v && v.kind !== 'person') return { refs: [v], text, plural: false };
    if (!ids.length) return null;
    const single = ids.length === 1;
    const name = g.people[ids[0]].name;
    let out = text;
    if (single) {
      const d = DRAFT_TO_RE.exec(text);
      out = d ? `Draft a message to ${name}${(d[2] ?? d[3] ?? '').replace(/^\s*(?:asking|about|to)\b/i, (m) => ` ${m.trim()}`)}` : nameInto(text, name);
    }
    return { refs: ids.map((id) => ({ kind: 'person' as const, id })), text: out.replace(/\s+/g, ' ').trim(), plural: !single };
  }
  // "is there", "there are", "make it": not a reference to anything
  if (THING.test(text.replace(/\b(?:is|are|was|were|isn't|aren't)\s+there\b|\bthere(?:'s|\s+is|\s+are|\s+was|\s+were)\b|\b(?:make|made|get|got|take)\s+it\b|\bit'?s\b|\bit (?:is|was)\b/gi, ''))) {
    const ref: Resolved['refs'][number] | null = v && v.kind !== 'person' ? v
      : ctx?.events?.find((id) => id in g.events) ? { kind: 'event', id: ctx.events.find((id) => id in g.events)! }
      : ctx?.companies?.[0] ? { kind: 'company', id: ctx.companies[0] }
      : ctx?.places?.find((id) => id in g.places) ? { kind: 'place', id: ctx.places.find((id) => id in g.places)! } : null;
    if (!ref) return null;
    // "it" alone is too common to rewrite blindly: only "this/that event", "there"/"here" after a place word, and "it" as the object of a question
    const nm = ref.kind === 'event' ? g.events[ref.id]?.name : ref.kind === 'place' ? g.places[ref.id]?.name : null;
    let out = text;
    if (nm) {
      out = out.replace(/\b(?:this|that) (?:event|hackathon|place|company)\b/gi, nm)
        .replace(/\b(at|in|into|to|from|get me|going|go|going to)\s+(?:there|here)\b/gi, `$1 ${nm}`)
        .replace(/\bwho(?:'s| is| are)\s+(?:there|here)\b/gi, `who is at ${nm}`)
        .replace(/^(when|where|what|who|how)\b(.*)\bit\b/i, (_m, w: string, mid: string) => `${w}${mid}${nm}`)
        .replace(/\babout it\b/gi, `about ${nm}`);
    }
    return { refs: [ref], text: out, plural: false };
  }
  // An event or place card is open and the question is about an event without naming one ("Who should I team with?", "Who's going?",
  // "Who are the judges?"): it is about the card on screen, not the event on now.
  if (v && (v.kind === 'event' || v.kind === 'place') && EVENT_Q.test(text) && !NAMES_SOMETHING.test(text)) {
    const nm = v.kind === 'event' ? g.events[v.id]?.name : g.places[v.id]?.name;
    const prep = /\b(?:going|attending|coming|registered)\b/i.test(text) ? 'to' : 'at';
    if (nm) return { refs: [v], text: `${text.replace(/[\s?.!]+$/, '')} ${prep} ${nm}?`, plural: false };
  }
  return null;
}

/** A question about an event's people or programme that does not say which event. */
const EVENT_Q = /\b(?:team(?:\s+up)?\s+with|teammates?|who should i (?:meet|talk to|know)|who(?:'s|\s+is|\s+are|\s+was|\s+were)\s+(?:going|attending|coming|registered|judging|hosting|speaking|running it)|who (?:went|attended|registered)|judges?|hosts?|organi[sz]ers?|sponsors?|prizes?|tracks?|speakers?|how many (?:people|registered)|what are people posting)\b/i;
/** The question already names an event or place ("... at Hack the North", "... for GenAI Genesis"). */
const NAMES_SOMETHING = /\b(?:at|for|in|from|to)\s+(?:[A-Z0-9][\w&'.-]*)/;

// ---------------------------------------------------------------- ties between two people (every edge kind, with sources)

export interface Tie { kind: string; text: string; sourceUrl: string; weight: number }
const TIE_WEIGHT: Record<string, number> = { teammate: 5, collaborator: 4, coworker: 3, confirmed: 3, post_mention: 2, mutual_follow: 2, met: 2, classmate: 1.5, same_org: 1 };

function attendeeCounts(g: Graph): Map<string, number> {
  const c = new Map<string, number>();
  for (const e of g.edges) if (e.kind === 'attended' && e.dst.kind === 'event' && e.src.kind === 'person') c.set(e.dst.id, (c.get(e.dst.id) ?? 0) + 1);
  for (const ev of Object.values(g.events)) if (/devpost\.com/.test(ev.url)) c.set(ev.id, Math.max(c.get(ev.id) ?? 0, 60));
  return c;
}

/** A clean line for a public-data tie. */
function tieText(e: Edge, meId: string, otherName: string): string {
  const ev = e.evidence.trim().replace(/[.]+$/, '');
  if (e.kind === 'mutual_follow') return 'You follow each other on GitHub';
  if (e.kind === 'collaborator' && /^both contribute/i.test(ev)) return `You both contribute to ${ev.replace(/^both contribute to\s*/i, '')}`;
  if (e.kind === 'post_mention') return ev.length > 200 ? `${ev.slice(0, 197)}…` : ev;
  if (!ev) return e.kind === 'teammate' ? `Built a project with ${otherName}` : 'Confirmed connection';
  void meId;
  return ev;
}

/**
 * Every tie between two people the graph has, strongest first: shared projects (teammate edges), every public-data tie (TIE_KINDS:
 * GitHub repos and follows, LinkedIn posts, coworkers, classmates, orgs), confirmed links, StreetPass passes, shared events (small rooms
 * count more than big hackathons) and the people you both know. Each with its source page.
 */
export function tiesBetween(input: Graph, a: string, b: string): Tie[] {
  const g = visible(input);
  const out: Tie[] = [];
  const other = g.people[b]?.name ?? 'them';
  const seen = new Set<string>();
  const put = (t: Tie) => { const k = `${t.kind}|${t.text.toLowerCase()}`; if (!seen.has(k)) { seen.add(k); out.push(t); } };
  for (const e of g.edges) {
    if (e.src.kind !== 'person' || e.dst.kind !== 'person') continue;
    if (!((e.src.id === a && e.dst.id === b) || (e.src.id === b && e.dst.id === a))) continue;
    if (e.kind === 'teammate') put({ kind: 'teammate', text: /"([^"]+)"/.test(e.evidence) ? `Built "${/"([^"]+)"/.exec(e.evidence)![1]}" together` : tieText(e, a, other), sourceUrl: e.sourceUrl, weight: TIE_WEIGHT.teammate });
    else if (TIE_KINDS.has(e.kind)) put({ kind: e.kind, text: tieText(e, a, other), sourceUrl: e.sourceUrl, weight: TIE_WEIGHT[e.kind] ?? 1 });
    else if (e.confirmed) put({ kind: 'confirmed', text: tieText(e, a, other), sourceUrl: e.sourceUrl, weight: TIE_WEIGHT.confirmed });
  }
  if (a === g.meId || b === g.meId) {
    const them = a === g.meId ? b : a;
    for (const p of g.streetpass ?? []) if (p.personId === them && passIsTie(p) && !p.demo) put({ kind: 'met', text: passEvidence(p), sourceUrl: '', weight: TIE_WEIGHT.met });
  }
  const counts = attendeeCounts(g);
  const h = sharedHistory(g, a, b);
  // presence from a public post is not being in the room together
  const postOnly = (evId: string) => g.edges.some((e) => e.dst.id === evId && (e.src.id === a || e.src.id === b) && isPostPresence(e));
  for (const ev of h.events) {
    if (postOnly(ev.eventId)) continue;
    const big = (counts.get(ev.eventId) ?? 0) >= 60;
    put({ kind: big ? 'event_big' : 'event', text: `Both at ${ev.name}`, sourceUrl: ev.sourceUrl, weight: big ? 0.25 : 1 });
  }
  const mutual = mutualPeople(input, a, b);
  if (mutual.length) put({ kind: 'mutual', text: `${plural(mutual.length, 'person', 'people')} you both know`, sourceUrl: '', weight: 0.5 * Math.min(mutual.length, 4) });
  return out.sort((x, y) => y.weight - x.weight);
}

/** "Built "Bin Buddy" together; follow each other on GitHub; 2 events together", counted, never invented. */
export function tieSummary(ties: Tie[]): string {
  const projects = ties.filter((t) => t.kind === 'teammate').map((t) => /"([^"]+)"/.exec(t.text)?.[1]).filter((x): x is string => !!x);
  const parts: string[] = [];
  if (projects.length) parts.push(`built ${list(projects.slice(0, 3).map((p) => `"${p}"`))} together`);
  for (const t of ties) {
    if (t.kind === 'collaborator') parts.push(t.text.replace(/^You both/, 'both'));
    else if (t.kind === 'mutual_follow') parts.push('follow each other on GitHub');
    else if (t.kind === 'post_mention') parts.push('named together in a LinkedIn post');
    else if (t.kind === 'coworker' || t.kind === 'classmate' || t.kind === 'same_org' || t.kind === 'confirmed') parts.push(t.text.replace(/^./, (c) => c.toLowerCase()));
    else if (t.kind === 'met') parts.push(t.text.replace(/^./, (c) => c.toLowerCase()));
  }
  const evs = ties.filter((t) => t.kind === 'event' || t.kind === 'event_big').length;
  if (evs) parts.push(`${plural(evs, 'event')} together`);
  const m = ties.find((t) => t.kind === 'mutual');
  if (m) parts.push(m.text);
  return [...new Set(parts)].join('; ');
}

/** People ranked by real ties to the owner (never the owner, never someone with the owner's own name). */
export function strongestTies(input: Graph, limit = 6): { personId: string; score: number; ties: Tie[] }[] {
  const g = visible(input);
  const me = g.people[g.meId];
  const meName = me?.name.trim().toLowerCase();
  const cands = new Set<string>();
  for (const e of g.edges) {
    if (e.src.kind !== 'person') continue;
    if (e.src.id === g.meId && e.dst.kind === 'person') cands.add(e.dst.id);
    if (e.dst.id === g.meId) cands.add(e.src.id);
  }
  for (const k of knowsWhy(g).keys()) cands.add(k);
  const rows: { personId: string; score: number; ties: Tie[] }[] = [];
  for (const id of cands) {
    const p = g.people[id];
    if (!p || id === g.meId || p.name.trim().toLowerCase() === meName) continue;
    const ties = tiesBetween(input, g.meId, id);
    // shared big rooms alone are not a connection
    if (!ties.some((t) => t.kind !== 'event_big' && t.kind !== 'mutual')) continue;
    rows.push({ personId: id, score: ties.reduce((s, t) => s + t.weight, 0), ties });
  }
  return rows.sort((x, y) => y.score - x.score || g.people[x.personId].name.localeCompare(g.people[y.personId].name)).slice(0, limit);
}

// ---------------------------------------------------------------- the answers

const SHOW_MAP_RE = /\b(?:show|put|pin|highlight|light up|point out|find|see|display|plot)\b[^?]*\b(?:on|in)\s+(?:the|my)\s+map\b|\bmap (?:them|those|these|him|her)\b|^\s*where are (?:they|those people|these people)\b/i;
const PAIR_RE = /^\s*(?:so\s+)?how (?:is|are|was|were)\s+(.+?)\s+(?:connected|linked|related|tied)\s+(?:to|with)\s+(.+?)\s*[?.!]*$|^\s*(?:so\s+)?how (?:does|did)\s+(.+?)\s+know\s+(.+?)\s*[?.!]*$|^\s*(?:so\s+)?how (?:do|did)\s+(.+?)\s+(?:and|&)\s+(.+?)\s+(?:know each other|connect|meet)\s*[?.!]*$/i;
const MOST_CONNECTED_RE = /\bwho (?:knows|is connected to|is tied to|has) the most (?:people|connections|ties)\b|\bmost[- ]connected (?:people|person)\b|\bwho(?:'s| is) the most connected\b/i;
const COUNT_WHERE_RE = /^\s*how many (?:people|of my connections|of my contacts|people i know|folks)\s+(?:(?:in|on) my (?:network|graph|world|map)\s+)?(?:go to|went to|study at|studied at|are at|attend|attended|are from|work at|work for|worked at|are in)\s+(.+?)\s*[?.!]*$|^\s*who (?:in my network|on my map|do i know who) (?:goes to|went to|studies at|studied at|works at|is at|attends)\s+(.+?)\s*[?.!]*$/i;
const STRONGEST_RE = /\b(?:strongest|closest|best|tightest|most important|top)\s+(?:connections?|ties|relationships|contacts|people|friends)\b|\bwho (?:am i|i am) closest (?:to|with)\b|\bwho do i know (?:best|the best|most)\b/i;
const NETWORK_RE = /\bhow (?:big|large) is my (?:network|graph|world|map)\b|\bhow many (?:people|connections|contacts) (?:are )?(?:in|on) my (?:network|graph|world|map)\s*(?:in total|total|altogether)?\s*[?.!]*$|\bhow many (?:people|connections) do i (?:have|know)\b|\bsize of my network\b/i;
const MY_EVENTS_RE = /\bwhat (?:events?|hackathons?|meetups?)?\s*(?:am i|i'm|are we)\s+(?:going|signed up|registered|attending|heading)\b|\b(?:my|which) (?:upcoming )?(?:events|agenda|schedule|calendar)\b(?!.*\b(?:sync|connect|import|export|link|add|google|outlook|ical)\b)|\bwhat(?:'s| is) on my (?:agenda|calendar|schedule)\b|\bwhere am i going\b/i;
const CALENDAR_RE = /\b(?:sync|connect|link|import|export|add|integrate|hook up|subscribe)\b[^?]*\bcalendar\b|\b(?:google|outlook|apple|ical|icloud)\s+calendar\b|\bcalendar (?:sync|integration|feed)\b/i;
const WHEN_RE = /^\s*(?:so\s+)?when\s+(?:is|was|does|did|will)\s+(.+?)(?:\s+(?:start|end|finish|happen|run|over|on))?\s*[?.!]*$/i;
const ABOUT_RE = /^\s*(?:(?:so|and|ok|okay|hey)[,\s]+)?(?:who is|who's|tell me (?:more )?about|what does|what do|what is|what's)\s+(.+?)(?:\s+(?:do|does|doing(?: (?:right )?now| these days| lately)?|do for (?:work|a living)|work on|working on(?: (?:right )?now| these days| lately)?|work as|up to(?: (?:right )?now| these days| lately)?))?\s*[?.!]*$/i;
const BUILT_RE = /^\s*(?:(?:so|and|ok|okay|hey)[,\s]+)?what (?:has|have|did|does|do)\s+(.+?)\s+(?:built|build|made|make|shipped|ship|worked on|work on|created|create)\b.*$|^\s*(?:show me\s+)?(.+?)'s (?:projects|builds|hackathon projects)\s*[?.!]*$/i;
const KNOW_RE = /^\s*(?:so\s+)?(?:how (?:do|did) i (?:know|meet|connect (?:to|with))|how am i (?:connected|linked|tied) (?:to|with)|what(?:'s| is) my (?:connection|link|tie|relationship) (?:to|with)|why (?:do|did) i know)\s+(.+?)\s*[?.!]*$/i;
const KNOW2_RE = /^\s*(?:so\s+)?how (?:do|are|did|does)\s+(.+?)\s+(?:and|&)\s+(?:i|me)\s+(?:connect|connected|know each other|meet|related|linked)\b/i;
const MUTUAL_RE = /\b(?:mutual (?:connections?|friends?|people)|people (?:we|i) both know|who do (?:we|i) both know)\b[^?]*?\b(?:with|and)\s+(.+?)\s*[?.!]*$/i;

const STOP_WORDS = new Set(['the', 'a', 'an', 'this', 'that', 'event', 'hackathon', 'it', 'there', 'here']);

/** A person from a phrase: an id the resolver put there by name, else a loose name match. */
function personIn(g: Graph, phrase: string, refs: NodeRef[]): Person | null {
  const p = phrase.trim().replace(/[?.!]+$/, '');
  const byRef = refs.filter((r) => r.kind === 'person').map((r) => g.people[r.id]).find((x) => x && p.toLowerCase().includes(x.name.toLowerCase()));
  if (byRef) return byRef;
  if (/^(?:i|me|my|myself|you|we|us|people|everyone|someone|anyone)$/i.test(p)) return null;
  return findPersonLoose(g, p);
}

function eventIn(g: Graph, phrase: string, refs: NodeRef[]) {
  const words = phrase.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP_WORDS.has(w));
  const byRef = refs.find((r) => r.kind === 'event' && g.events[r.id] && words.every((w) => g.events[r.id].name.toLowerCase().includes(w)));
  if (byRef) return g.events[byRef.id];
  if (!words.length) return null;
  const hits = Object.values(g.events).filter((e) => words.every((w) => e.name.toLowerCase().includes(w)));
  // the soonest upcoming (or on now) first, then the latest past one
  const now = Date.now();
  return hits.sort((x, y) => {
    const ex = eventEnded(x, now) ? 1 : 0, ey = eventEnded(y, now) ? 1 : 0;
    return ex - ey || (ex === 0 ? (x.startsAt ?? '').localeCompare(y.startsAt ?? '') : (y.startsAt ?? '').localeCompare(x.startsAt ?? ''));
  })[0] ?? null;
}

function showOnMap(g: Graph, refs: NodeRef[]): Answer | null {
  const people = refs.filter((r) => r.kind === 'person' && g.people[r.id]);
  const shown = people.length ? people : refs.filter((r) => (r.kind === 'event' && g.events[r.id]) || (r.kind === 'place' && g.places[r.id]));
  if (!shown.length) return null;
  const names = shown.map((r) => (r.kind === 'person' ? g.people[r.id].name : r.kind === 'event' ? g.events[r.id].name : g.places[r.id].name));
  const lead = shown.length === 1 ? `Here is ${names[0]} on the map.` : `Here ${shown.length === 2 ? 'are both' : `are all ${shown.length}`} on the map: ${list(names.slice(0, 6))}${names.length > 6 ? ` and ${names.length - 6} more` : ''}.`;
  const blocks: Block[] = [{ type: 'text', text: lead }];
  if (shown.length === 1) blocks.push({ type: 'flyTo', ref: shown[0] });
  else blocks.push({ type: 'minimap', caption: `${plural(shown.length, people.length ? 'person' : 'place', people.length ? 'people' : 'places')} from your last answer`, refs: shown.slice(0, 24) as { kind: 'person' | 'event' | 'place'; id: string }[] });
  const p0 = people[0] ? g.people[people[0].id] : null;
  return { blocks, followUps: p0 ? [`How do I know ${p0.name}?`, `What has ${p0.name} built?`] : [] };
}

/** Projects a person built (Devpost), newest first, each with its page. */
async function projectsOfPerson(personId: string): Promise<{ name: string; url: string | null; event: string | null; startsAt: string | null; tagline: string | null; winner: boolean; mates: string[] }[]> {
  const rows = await sql()`select pr.name, pr.url, pr.tagline, pr.winner, ev.name as event_name, ev.starts_at,
      coalesce((select array_agg(q.name) from project_members m2 join people q on q.id = m2.person_id where m2.project_id = pr.id and q.id <> ${personId} and not q.hidden), '{}') as mates
    from project_members m join projects pr on pr.id = m.project_id left join events ev on ev.id = pr.event_id
    where m.person_id = ${personId} order by ev.starts_at desc nulls last limit 12`;
  const seen = new Set<string>();
  return rows.filter((r) => { const k = String(r.name).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .map((r) => ({ name: String(r.name), url: http(r.url), event: r.event_name ?? null, startsAt: r.starts_at ? new Date(r.starts_at).toISOString() : null, tagline: r.tagline ?? null, winner: !!r.winner, mates: (r.mates as string[]) ?? [] }));
}

/** Where a person says they work, now (first) or before, each with the page that says it. */
async function rolesOfPerson(personId: string): Promise<{ text: string; sourceUrl: string | null; current: boolean }[]> {
  const rows = await sql()`select c.name, cp.title, cp.evidence, cp.source_url, p.source_url as person_url from company_people cp join companies c on c.id = cp.company_id join people p on p.id = cp.person_id where cp.person_id = ${personId} and not c.hidden limit 12`;
  return rows.map((r) => {
    const status = employmentOf(String(r.evidence ?? ''), r.title ?? null, String(r.name));
    const src = http(r.source_url) ?? (/^Headline:/i.test(String(r.evidence)) ? http(r.person_url) : null);
    return { text: rolePhrase(r.title ?? null, String(r.name), status), sourceUrl: src, current: status === 'current' };
  }).sort((a, b) => Number(b.current) - Number(a.current));
}

/** "Software Engineer at Shopify" from the person's own fields, never a location. */
export function roleLine(p: Person): string | null {
  const cands = [p.role, p.jobTitle && p.company ? `${p.jobTitle} at ${p.company}` : null, p.publicRole, p.headline];
  return cands.find((c) => c && c.trim() && !isLocationLike(c, p.location)) ?? null;
}

async function aboutPerson(g: Graph, p: Person, step: (s: Step) => void): Promise<Answer> {
  step({ tool: 'get_node', label: `Reading what the public pages say about ${first(p.name)}`, nodes: [{ kind: 'person', id: p.id }] });
  const [roles, projects] = await Promise.all([rolesOfPerson(p.id).catch(() => []), projectsOfPerson(p.id).catch(() => [])]);
  const cur = roles.filter((r) => r.current);
  const role = cur[0]?.text ?? roleLine(p);
  const ties = p.id === g.meId ? [] : tiesBetween(g, g.meId, p.id);
  const tieLine = ties.length ? tieSummary(ties) : '';
  const school = p.school && !(role ?? '').toLowerCase().includes(p.school.toLowerCase()) ? ` and studies at ${p.school}` : '';
  const lead = role ? `${p.name}: ${role.replace(/^./, (c) => c.toUpperCase())}${school}.` : projects.length ? `${p.name} builds at hackathons: ${plural(projects.length, 'project')} on Devpost${school}.` : `The public pages I have read don't say what ${p.name} does yet.`;
  const second = p.id === g.meId ? '' : tieLine ? ` You ${tieLine.replace(/^both /, 'both ')}.` : ' I have no public tie between you yet.';
  const items: { title: string; subtitle: string | null; url: string | null }[] = [];
  for (const r of roles.slice(0, 4)) items.push({ title: r.text, subtitle: r.current ? 'Their own profile' : 'Their own profile (past or upcoming)', url: r.sourceUrl });
  for (const pr of projects.slice(0, 4)) items.push({ title: `Built "${pr.name}"${pr.winner ? ' (won a prize)' : ''}`, subtitle: [pr.event, pr.tagline].filter(Boolean).join(' · ') || null, url: pr.url });
  const blocks: Block[] = [{ type: 'text', text: (lead + second).trim() }];
  if (items.length) blocks.push({ type: 'list', title: `What the sources say about ${first(p.name)}`, items });
  const tieItems = ties.filter((t) => t.kind !== 'mutual').slice(0, 5).map((t) => ({ title: t.text, subtitle: null, url: http(t.sourceUrl) }));
  if (tieItems.length) blocks.push({ type: 'list', title: 'How you are connected', items: tieItems });
  blocks.push({ type: 'flyTo', ref: { kind: 'person', id: p.id } });
  return { blocks, followUps: [`How do I know ${p.name}?`, `Draft a message to ${p.name}`] };
}

async function builtBy(g: Graph, p: Person, step: (s: Step) => void): Promise<Answer> {
  step({ tool: 'person_projects', label: `Looking up what ${first(p.name)} has built`, nodes: [{ kind: 'person', id: p.id }] });
  const projects: Awaited<ReturnType<typeof projectsOfPerson>> = await projectsOfPerson(p.id).catch(() => []);
  // teammate edges in your graph that the projects table may not have
  for (const e of g.edges) {
    if (e.kind !== 'teammate' || (e.src.id !== p.id && e.dst.id !== p.id)) continue;
    const t = /"([^"]+)"/.exec(e.evidence)?.[1];
    if (t && !projects.some((x) => x.name.toLowerCase() === t.toLowerCase())) projects.push({ name: t, url: http(e.sourceUrl), event: null, startsAt: null, tagline: null, winner: false, mates: [g.people[e.src.id === p.id ? e.dst.id : e.src.id]?.name].filter(Boolean) as string[] });
  }
  if (!projects.length) return { blocks: [{ type: 'text', text: `I have no public projects for ${p.name} yet: nothing on Devpost or in a shared repo that I have read.` }], followUps: [`Who is ${p.name}?`, `How do I know ${p.name}?`] };
  const wins = projects.filter((x) => x.winner).length;
  const lead = `${p.name} has ${plural(projects.length, 'public project')}${wins ? `, ${wins === 1 ? '1 of them a prize winner' : `${wins} of them prize winners`}` : ''}; the latest is "${projects[0].name}"${projects[0].event ? ` at ${projects[0].event}` : ''}.`;
  return {
    blocks: [{ type: 'text', text: lead }, { type: 'list', title: `Built by ${p.name}`, items: projects.slice(0, 8).map((x) => ({ title: x.name, subtitle: [x.event, x.tagline, x.mates.length ? `with ${list(x.mates.slice(0, 3))}` : null].filter(Boolean).join(' · ') || null, url: x.url })), ...(projects.length > 8 ? { more: projects.length - 8 } : {}) }, { type: 'flyTo', ref: { kind: 'person', id: p.id } }],
    followUps: [`How do I know ${p.name}?`, `Draft a message to ${p.name}`],
  };
}

function howIKnow(g: Graph, p: Person, step: (s: Step) => void): Answer {
  step({ tool: 'shared_history', label: `Reading every tie between you and ${first(p.name)}`, nodes: [{ kind: 'person', id: g.meId }, { kind: 'person', id: p.id }] });
  const ties = tiesBetween(g, g.meId, p.id);
  if (!ties.length || ties.every((t) => t.kind === 'mutual' || t.kind === 'event_big')) {
    // the same route the home card's intro door names (bestRoute), so the card and the chat agree
    const path = bestRoute(g, p.id)?.steps ?? null;
    const via = path && path.length > 1 ? g.people[path[0].personId] : null;
    const lead = via ? `You have no direct public tie to ${p.name}; the shortest route is through ${via.name} (${path![0].evidence.replace(/[.]+$/, '')}).` : `I can't find a public tie between you and ${p.name} yet, so a first message would be a cold one.`;
    const extra = ties.find((t) => t.kind === 'mutual');
    const blocks: Block[] = [{ type: 'text', text: lead + (extra ? ` You have ${extra.text}.` : '') }];
    if (path) blocks.push({ type: 'path', toId: p.id, steps: path });
    return { blocks, followUps: via ? [`How do I get introduced to ${p.name}?`, `Who is ${p.name}?`] : [`Draft a message to ${p.name}`, `Who is ${p.name}?`] };
  }
  const lead = `You know ${p.name}: you ${tieSummary(ties)}.`;
  const items = ties.filter((t) => t.kind !== 'mutual').slice(0, 8).map((t) => ({ title: t.text, subtitle: t.kind === 'event_big' ? 'A big room: many people were there' : null, url: http(t.sourceUrl) }));
  const mutual = mutualPeople(g, g.meId, p.id);
  const blocks: Block[] = [{ type: 'text', text: lead }, { type: 'list', title: `Every tie between you and ${first(p.name)}`, items }];
  if (mutual.length) blocks.push({ type: 'people', title: 'People you both know', people: mutual.slice(0, 8).map((id) => ({ personId: id, reason: tieSummary(tiesBetween(g, g.meId, id)).replace(/^./, (c) => c.toUpperCase()) || 'Someone you know', sourceUrl: null })) });
  blocks.push({ type: 'flyTo', ref: { kind: 'person', id: p.id } });
  return { blocks, followUps: [`What has ${p.name} built?`, `Draft a message to ${p.name}`] };
}

function strongest(g: Graph, step: (s: Step) => void): Answer {
  const rows = strongestTies(g, 6);
  step({ tool: 'shared_history', label: 'Counting the real ties you have with each person', nodes: rows.map((r) => ({ kind: 'person' as const, id: r.personId })) });
  if (!rows.length) return { blocks: [{ type: 'text', text: 'I have no direct ties for you yet: no shared projects, GitHub or LinkedIn ties.' }], followUps: ['Who should I meet next?'] };
  const top = rows.slice(0, 3).map((r) => `${g.people[r.personId].name} (${tieSummary(r.ties)})`);
  return {
    blocks: [
      { type: 'text', text: `Your strongest ties are ${list(top)}.` },
      { type: 'people', title: 'Your strongest connections', people: rows.map((r) => ({ personId: r.personId, reason: tieSummary(r.ties).replace(/^./, (c) => c.toUpperCase()), sourceUrl: http(r.ties.find((t) => http(t.sourceUrl))?.sourceUrl) })) },
    ],
    followUps: [`How do I know ${g.people[rows[0].personId].name}?`, 'Who have I built the most with?'],
  };
}

/** "How is David connected to Aathithya?": every tie between two other people, each with its source; null when there is none. */
function pairAnswer(g: Graph, a: Person, b: Person, step: (s: Step) => void): Answer | null {
  step({ tool: 'shared_history', label: `Reading the ties between ${first(a.name)} and ${first(b.name)}`, nodes: [{ kind: 'person', id: a.id }, { kind: 'person', id: b.id }] });
  const third = (s: string) => s.replace(/^You follow each other/, 'They follow each other').replace(/^You both/, 'Both').replace(/people you both know/, 'people they both know').replace(/person you both know/, 'person they both know');
  const ties = tiesBetween(g, a.id, b.id).map((t) => ({ ...t, text: third(t.text) }));
  if (!ties.length) return null;
  const lead = `${a.name} and ${b.name} ${third(tieSummary(ties))}.`;
  const items = ties.filter((t) => t.kind !== 'mutual').slice(0, 8).map((t) => ({ title: t.text, subtitle: null, url: http(t.sourceUrl) }));
  const blocks: Block[] = [{ type: 'text', text: lead }];
  if (items.length) blocks.push({ type: 'list', title: `Ties between ${first(a.name)} and ${first(b.name)}`, items });
  return { blocks, followUps: [`How do I know ${a.name}?`, `How do I know ${b.name}?`] };
}

/** "Who knows the most people in my network?": people on your map ranked by their own direct ties (teammates, public-data ties,
 *  confirmed links) to other people on your map. You are left out; shared events alone do not count. */
function mostConnected(input: Graph, step: (s: Step) => void): Answer {
  step({ tool: 'graph', label: 'Counting ties between the people on your map', nodes: [] });
  const g = visible(input);
  const ties = new Map<string, Set<string>>();
  const add = (a: string, b: string) => { if (a === g.meId || b === g.meId) return; (ties.get(a) ?? ties.set(a, new Set()).get(a)!).add(b); };
  for (const e of g.edges) {
    if (e.src.kind !== 'person' || e.dst.kind !== 'person' || e.src.id === e.dst.id) continue;
    if (e.kind !== 'teammate' && !TIE_KINDS.has(e.kind) && !e.confirmed) continue;
    if (!(e.src.id in g.people) || !(e.dst.id in g.people)) continue;
    add(e.src.id, e.dst.id); add(e.dst.id, e.src.id);
  }
  const known = knowsWhy(g);
  const top = [...ties].filter(([id]) => id in g.people).sort((a, b) => b[1].size - a[1].size || g.people[a[0]].name.localeCompare(g.people[b[0]].name)).slice(0, 6);
  if (!top.length) return { blocks: [{ type: 'text', text: 'I have no ties between the other people on your map yet, so I cannot say who knows the most of them.' }], followUps: ['Who are my strongest connections?'] };
  const [first0] = top;
  const lead = `${g.people[first0[0]].name} is tied to the most people on your map: ${plural(first0[1].size, 'person', 'people')} through projects, GitHub or LinkedIn.`;
  return {
    blocks: [
      { type: 'text', text: lead },
      { type: 'people', title: 'Most connected on your map', people: top.map(([id, set]) => ({ personId: id, reason: `Tied to ${plural(set.size, 'person', 'people')} on your map${known.has(id) ? '; you know them' : ''}`, sourceUrl: null })) },
    ],
    followUps: [`How do I know ${g.people[first0[0]].name}?`, 'Who are my strongest connections?'],
  };
}

/** "How many people in my network go to Waterloo?": people on your map whose own profile (school, company, title, headline) names it. */
function peopleMatching(g: Graph, phraseIn: string, step: (s: Step) => void): Answer | null {
  const phrase = phraseIn.replace(/^(?:the|a|an)\s+/i, '').replace(/\s+(?:university|uni)$/i, '').trim();
  if (phrase.length < 2 || /^(?:it|there|here|events?|hackathons?)$/i.test(phrase)) return null;
  step({ tool: 'graph', label: `Looking for ${phrase} on the profiles on your map`, nodes: [] });
  const re = new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  const known = knowsWhy(g);
  const hits: { id: string; why: string }[] = [];
  for (const p of Object.values(g.people)) {
    if (p.id === g.meId || p.hidden) continue;
    const f = [p.school, p.role, p.company && p.jobTitle ? `${p.jobTitle} at ${p.company}` : p.company, p.headline].find((x) => x && re.test(x) && !isLocationLike(x, p.location));
    if (f) hits.push({ id: p.id, why: f.length > 90 ? `${f.slice(0, 90).replace(/\s+\S*$/, '')}...` : f });
  }
  hits.sort((a, b) => Number(known.has(b.id)) - Number(known.has(a.id)) || g.people[a.id].name.localeCompare(g.people[b.id].name));
  if (!hits.length) return { blocks: [{ type: 'text', text: `No one on your map names ${phrase} on their public profiles yet.` }], followUps: ['How big is my network?'] };
  const k = hits.filter((h) => known.has(h.id)).length;
  return {
    blocks: [
      { type: 'text', text: `${plural(hits.length, 'person', 'people')} on your map ${hits.length === 1 ? 'names' : 'name'} ${phrase} on their public profiles${k ? `; you know ${k} of them` : ''}.` },
      { type: 'people', title: `On your map: ${phrase}`, people: hits.slice(0, 12).map((h) => ({ personId: h.id, reason: h.why + (known.has(h.id) ? '; you know them' : ''), sourceUrl: null })) },
    ],
    followUps: hits[0] ? [`How do I know ${g.people[hits[0].id].name}?`, 'Who are my strongest connections?'] : [],
  };
}

function networkAnswer(g: Graph, step: (s: Step) => void): Answer {
  step({ tool: 'graph', label: 'Counting the people on your map', nodes: [] });
  const n = networkSize(g);
  const known = knowsWhy(g).size;
  const events = Object.keys(g.events).length;
  return {
    blocks: [
      { type: 'text', text: `Your network has ${plural(n, 'person', 'people')} on your map, and you have a direct tie to ${known} of them (projects, GitHub, LinkedIn, shared small events or StreetPass).` },
      { type: 'stats', title: null, items: [{ label: 'People', value: n }, { label: 'You know', value: known }, { label: 'Events', value: events }] },
    ],
    followUps: ['Who are my strongest connections?', 'Who should I meet next?'],
  };
}

async function myEvents(g: Graph, sessionId: string, step: (s: Step) => void, calendar: boolean): Promise<Answer> {
  step({ tool: 'upcoming_events', label: 'Reading your agenda', nodes: [] });
  // the same rows, in the same order, as the agenda on screen
  const rows = await computeAgenda(g, sessionId, Date.now(), 12).catch(() => []);
  const mine = rows.filter((r) => r.group === 'now' || r.group === 'world');
  const going = mine.filter((r) => /you are (?:here|on the guest list)/i.test(r.reason));
  const others = rows.length - mine.length;
  const fmt = (r: (typeof rows)[number]) => `${r.name} (${r.group === 'now' ? 'on now' : torontoRange(r.startsAt, r.endsAt)})`;
  const calNote = calendar ? 'Calendar sync is coming soon, so I can\'t read or write your calendar yet. ' : '';
  // short: the events you are going to by name; the rest of your world and the agenda's suggestions as counts (the card lists them)
  const rest = mine.filter((r) => !going.includes(r));
  const lead = going.length
    ? `${calNote}You're going to ${list(going.slice(0, 3).map(fmt))}${going.length > 3 ? ` and ${going.length - 3} more` : ''}.${rest.length ? ` ${plural(rest.length, 'other event')} in your world ${rest.length === 1 ? 'is' : 'are'} on or coming up.` : ''}`
    : mine.length
    ? `${calNote}You're not on the guest list for anything yet. ${plural(mine.length, 'event')} in your world ${mine.length === 1 ? 'is' : 'are'} on or coming up, starting with ${fmt(mine[0])}.`
    : `${calNote}You have no upcoming events in your world yet.`;
  const blocks: Block[] = [{ type: 'text', text: lead + (others > 0 ? ` Your agenda also suggests ${plural(others, 'Toronto event')}.` : '') }];
  const ids = mine.map((r) => r.ref?.id).filter((x): x is string => !!x && x in g.events);
  if (ids.length) blocks.push({ type: 'schedule', title: going.length ? 'Your events' : 'In your world', items: ids.map((eventId) => ({ eventId, peopleIds: [] })) });
  return { blocks, followUps: ids.length ? [`Who is at ${g.events[ids[0]].name}?`, "What's on in Toronto this week?"] : ["What's on in Toronto this week?"] };
}

function whenAnswer(g: Graph, ev: Graph['events'][string]): Answer {
  const range = torontoRange(ev.startsAt, ev.endsAt);
  const where = g.places[ev.placeId ?? '']?.name;
  const lead = range ? `${ev.name} runs ${range} (Toronto time)${where ? ` at ${where}` : ''}.${onNowWords(ev)}` : `${ev.name} has no published date yet.`;
  return { blocks: [{ type: 'text', text: lead }, { type: 'event', eventId: ev.id, note: null }], followUps: [`Who is at ${ev.name}?`, `Who should I team with at ${ev.name}?`] };
}
/** " It is on now." / " It has ended." by the home card's rule (eventtime.ts). */
const onNowWords = (e: { startsAt: string | null; endsAt: string | null; kind: string }, now = Date.now()) => (eventIsOn(e, now) ? ' It is on now.' : eventEnded(e, now) ? ' It has ended.' : '');

/** "When is HackAI?" when this graph only holds an earlier edition: the event this app runs at (the home card's), if the words name it. */
export function homeWhenAnswer(ev: AtEvent, g: Graph): Answer {
  const range = torontoRange(ev.startsAt, ev.endsAt);
  const lead = range ? `${ev.name} runs ${range} (Toronto time)${ev.place ? ` at ${ev.place}` : ''}.${onNowWords(ev)}` : `${ev.name} has no published date yet.`;
  return { blocks: [{ type: 'text', text: lead }, ...(g.events[ev.id] ? [{ type: 'event' as const, eventId: ev.id, note: null }] : [])], followUps: [`Who is at ${ev.name}?`, `Who should I meet at ${ev.name}?`] };
}

/**
 * The follow-up and person answers built in code. `refs` are what the pronouns resolved to (or the chips). Returns null when the
 * question is not one of these, so the rest of the chat runs.
 */
export async function followUpAnswer(g: Graph, text: string, refs: NodeRef[], sessionId: string, step: (s: Step) => void): Promise<Answer | null> {
  const t = text.trim();
  if (SHOW_MAP_RE.test(t) && refs.length) return showOnMap(g, refs);
  if (CALENDAR_RE.test(t)) return myEvents(g, sessionId, step, true);
  if (MY_EVENTS_RE.test(t)) return myEvents(g, sessionId, step, false);
  if (MOST_CONNECTED_RE.test(t)) return mostConnected(g, step);
  const pm = PAIR_RE.exec(t);
  if (pm) {
    const [x, y] = pm[1] ? [pm[1], pm[2]] : pm[3] ? [pm[3], pm[4]] : [pm[5], pm[6]];
    const a = personIn(g, x, refs), b = personIn(g, y, refs);
    if (a && b && a.id !== b.id && a.id !== g.meId && b.id !== g.meId) { const r = pairAnswer(g, a, b, step); if (r) return r; }
  }
  let m = COUNT_WHERE_RE.exec(t);
  if (m) { const r = peopleMatching(g, (m[1] ?? m[2]).trim(), step); if (r) return r; }
  if (NETWORK_RE.test(t)) return networkAnswer(g, step);
  if (STRONGEST_RE.test(t) && !/\b(?:at|in|for)\s+\S/i.test(t.replace(/\bin my (?:network|graph|world)\b/i, ''))) return strongest(g, step);
  m = MUTUAL_RE.exec(t);
  if (m) {
    const p = personIn(g, m[1], refs);
    if (p && p.id !== g.meId) {
      const ids = mutualPeople(g, g.meId, p.id);
      step({ tool: 'shared_history', label: `Finding people you and ${first(p.name)} both know`, nodes: [{ kind: 'person', id: p.id }, ...ids.map((id) => ({ kind: 'person' as const, id }))] });
      return ids.length
        ? { blocks: [{ type: 'text', text: `You and ${p.name} both know ${plural(ids.length, 'person', 'people')}: ${list(ids.slice(0, 4).map((id) => g.people[id].name))}${ids.length > 4 ? ` and ${ids.length - 4} more` : ''}.` }, { type: 'people', title: `People you and ${first(p.name)} both know`, people: ids.slice(0, 8).map((id) => ({ personId: id, reason: tieSummary(tiesBetween(g, g.meId, id)).replace(/^./, (c) => c.toUpperCase()) || 'Someone you know', sourceUrl: null })) }], followUps: [`How do I know ${p.name}?`] }
        : { blocks: [{ type: 'text', text: `You and ${p.name} have no one you both know yet: no shared teammates or direct ties.` }], followUps: [`How do I know ${p.name}?`, `How do I get introduced to ${p.name}?`] };
    }
  }
  m = KNOW_RE.exec(t) ?? KNOW2_RE.exec(t);
  if (m) { const p = personIn(g, m[1], refs); if (p && p.id !== g.meId) return howIKnow(g, p, step); }
  m = BUILT_RE.exec(t);
  if (m && !/^(?:i|we|people|everyone|teams?|hackers?|folks)$/i.test((m[1] ?? m[2] ?? '').trim())) { const p = personIn(g, m[1] ?? m[2] ?? '', refs); if (p) return builtBy(g, p, step); }
  m = WHEN_RE.exec(t);
  if (m) {
    const ev = eventIn(g, m[1], refs);
    // only an ended edition in this graph (or none): the event on now that the home card shows wins when the words name it
    if (!ev || eventEnded(ev)) {
      const home = await atEventCached().catch(() => null);
      const words = m[1].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP_WORDS.has(w));
      if (home && !eventEnded(home) && words.length && words.every((w) => home.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').includes(w) || home.name.toLowerCase().replace(/[^a-z0-9]+/g, '').includes(w))) return homeWhenAnswer(home, g);
    }
    if (ev) return whenAnswer(g, ev);
  }
  m = ABOUT_RE.exec(t);
  if (m) {
    const phrase = m[1].replace(/^(?:a|an|the)\s+/i, '');
    // only a person (by a resolved pronoun or a full name in the graph); "what is HackAI" and "who is going" are other questions
    if (!/\b(?:going|registered|at|here|there|coming|on|happening|up|my|best|good|the most)\b/i.test(phrase)) {
      const p = personIn(g, phrase, refs);
      if (p && p.id !== g.meId) {
        const ans = await aboutPerson(g, p, step);
        // "what is X working on right now": public pages are not live, so say so first, then what they do show
        if (/\b(?:right now|now|these days|lately|currently)\b/i.test(t) && ans.blocks[0]?.type === 'text') {
          const b0 = ans.blocks[0];
          return { ...ans, blocks: [{ ...b0, text: `I don't know what ${p.name} is working on right now; public pages only show past work. ${b0.text.replace(new RegExp(`^${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*`), 'Their profile: ')}` }, ...ans.blocks.slice(1)] };
        }
        return ans;
      }
    }
  }
  return null;
}
