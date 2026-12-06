import type OpenAI from 'openai';
import { z } from 'zod';
import { isJunkTitle } from './city';
import { twoSentences, scrubRedacted } from './text';
import { eventFromTeamUp, teamUpBlocks, ensureLead } from './teamup';
import { buildDoorResponse, bestSource, inGraph, type Answer, type Block, type Step } from './blocks';
import { sql } from './sql';
import { loadGraph, personOf, projectsOf, HERE_NOW } from './db';
import { eventDetails, hackathonsOfPerson, techUsers, topJudges } from './hackq';
import { companyById, companyDoor, findCompany } from './companydb';
import { nicheQuestion, nicheSearch, nicheLead, nicheJsRegex, nicheEventMatch } from './niche';
import { routeOf, JOB_RE, INTRO_RE, CONNECT_RE, DOOR_RE, TEAM_RE, COMING_UP_RE, BUILT_MOST_RE, companyPhrase, DRAFT_ASK_RE } from './route';
import { parseCityQuestion, torontoDate, torontoDateTime, torontoRange, upcomingOnly } from './cityq';
import { findEventsByWords, listAttendees, listCityEvents, listPosts } from './citydb';
import { pickChannel, type Channel, type Draft } from './draft';
import { groundedDraft, linkClause, parseAsk, researchEvidence, isDraftCritique, type DraftAsk } from './grounded';
import { computeDoor, knows, pathBetween, sharedHistory } from './graph';
import { searchWeb } from './fetch';
import { frontier } from './llm';
import { PgJobStore } from './queue.pg';
import { describeConnection, findPersonLoose } from './connect';
import { enqueue } from './queue';
import { addEventUrl } from './sessions';
import { classifyUserEventUrl } from './luma';
import type { Graph, NodeRef, Person } from './types';
import type { PathStep, PathStrength } from './graph';
import { socialAnswer } from './chatsocial';
import { streetPassAnswer } from './chatstreetpass';
import { POST_PRESENCE } from './social';
import { composeAnswer, composeLayout, compareTwo, doorStats, insertAfter, passStats, rankBars, sanitizeBlocks, sharedTimeline, teamUpChips } from './genui';
import { topTech } from './genfacts';
import { attendeeOthers, companyLead, doorLead } from './answerparts';
import { atEventCached, briefingFor, cachedBriefing, nextDoorChips, type AtEvent } from './briefing';
import { eventEnd, eventEnded, eventIsOn, type Timed } from './eventtime';
import { askSwarm } from './swarmrun';
import { mentionsOf } from './mentions';
import { contextOf, followUpAnswer, resolveFollowUp, tiesBetween, type ChatContext, type ViewRef } from './chatfollow';
import { groundedStats, polishAnswer, supported, verifyAnswer } from './polish';
import { roleLine, tieSummary } from './chatfollow';
import { mutualPeople, networkSize } from './graph';

/** `lead` (model answers only): the lead sentence, sent while the card is still being composed. */
export type Emit = (event: 'step' | 'lead' | 'answer' | 'done', data: unknown) => void;

const MAX_STEPS = 6;
const refSchema = z.object({ kind: z.enum(['person', 'event', 'place']), id: z.string() });
const draftChannel = z.enum(['imessage', 'linkedin', 'instagram', 'x', 'gmail']);

/** What the model passes to the final `answer` tool. The server fills in the heavy data from ids. */
const modelBlock = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('people'), title: z.string(), people: z.array(z.object({ personId: z.string(), reason: z.string() })) }),
  z.object({ type: z.literal('intro'), personId: z.string(), why: z.string() }),
  z.object({ type: z.literal('path'), toId: z.string(), fromId: z.string().optional() }),
  z.object({ type: z.literal('event'), eventId: z.string(), note: z.string().nullish() }),
  z.object({ type: z.literal('schedule'), title: z.string(), eventIds: z.array(z.string()) }),
  z.object({ type: z.literal('place'), placeId: z.string(), note: z.string().nullish() }),
  z.object({ type: z.literal('door'), target: refSchema }),
  z.object({ type: z.literal('draft'), toId: z.string(), aboutId: z.string().nullish(), topic: z.string().nullish(), target: refSchema.nullish(), channel: draftChannel.nullish() }),
  z.object({ type: z.literal('flyTo'), ref: refSchema }),
  z.object({ type: z.literal('confirm'), action: z.enum(['add_event', 'research']), label: z.string(), payload: z.record(z.unknown()) }),
]);
const answerArgs = z.object({ blocks: z.array(z.unknown()), followUps: z.array(z.string()).nullish() });

const firstName = (n: string) => n.split(' ')[0];
const me = (g: Graph) => g.people[g.meId]?.name ?? '';


const TOOLS: OpenAI.Chat.ChatCompletionTool[] = [
  fn('find_people', 'Find people in the graph by name, headline or public role.', { query: { type: 'string' } }, ['query']),
  fn('get_node', 'Details and connections of one person, event or place.', { kind: { type: 'string', enum: ['person', 'event', 'place'] }, id: { type: 'string' } }, ['kind', 'id']),
  fn('find_event', 'Find an event by a loose name (e.g. "HackAI"), in the graph first, then in everything the service has read. Says whether it is on now.', { query: { type: 'string' } }, ['query']),
  fn('people_at', 'People at an event (hosts and attendees), known people first.', { eventId: { type: 'string' } }, ['eventId']),
  fn('path_between', 'Shortest chain of people between two people (max 3 hops).', { fromId: { type: 'string' }, toId: { type: 'string' } }, ['fromId', 'toId']),
  fn('door', 'Who can open a door (person, event or place): people the user knows, one hop away, and people with a public role.', { target: { type: 'object', properties: { kind: { type: 'string' }, id: { type: 'string' } }, required: ['kind', 'id'] } }, ['target']),
  fn('upcoming_events', 'Events that have not finished yet, with who will be there.', {}, []),
  fn('search_sources', 'Full-text search over the public pages read so far.', { query: { type: 'string' } }, ['query']),
  fn('ask_swarm', 'Ask up to 64 small agents on the TELUS GPU to read the stored public pages for a fact the graph tools did not give (what a project does, where someone works or studied, who organised or judged something). About 4 s. Returns answers, each with a verbatim quote and its source page.', { question: { type: 'string' } }, ['question']),
  fn('shared_history', 'Events, projects and mutual people the user shares with a person.', { personId: { type: 'string' } }, ['personId']),
  fn('draft_message', 'Draft a message to a person, researched and checked against the graph. `topic` is what the user wants to ask about when it is not a person (e.g. "a job at Aucctus", "robotics"); `aboutId` is a person to be introduced to. The draft it returns is final: show it with a draft block and never comment on its wording.', { toId: { type: 'string' }, aboutId: { type: 'string' }, topic: { type: 'string' }, target: { type: 'object', properties: { kind: { type: 'string' }, id: { type: 'string' } } }, channel: { type: 'string', enum: ['imessage', 'linkedin', 'instagram', 'x', 'gmail'] } }, ['toId']),
  fn('research', 'Research a question on the open web. Needs the user to confirm: finish with a confirm block, do not call this to run it.', { question: { type: 'string' } }, ['question']),
  fn('add_event', 'Add an event from a link. Needs confirmation: finish with a confirm block.', { url: { type: 'string' } }, ['url']),
  fn('answer', 'Give the final answer as blocks. Always call this last.', {
    blocks: { type: 'array', description: 'Blocks: {type:"text",text} | {type:"people",title,people:[{personId,reason}]} | {type:"intro",personId,why} | {type:"path",toId} | {type:"event",eventId,note} | {type:"schedule",title,eventIds} | {type:"place",placeId,note} | {type:"door",target:{kind,id}} | {type:"draft",toId,aboutId,topic,target,channel} | {type:"flyTo",ref:{kind,id}} | {type:"confirm",action:"add_event"|"research",label,payload}', items: { type: 'object' } },
    followUps: { type: 'array', items: { type: 'string' }, description: 'Up to 3 short next questions.' },
  }, ['blocks']),
];
function fn(name: string, description: string, properties: Record<string, unknown>, required: string[]): OpenAI.Chat.ChatCompletionTool {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } };
}

const nameOf = (g: Graph, r: NodeRef) => (r.kind === 'person' ? g.people[r.id]?.name : r.kind === 'event' ? g.events[r.id]?.name : g.places[r.id]?.name) ?? 'this';

/** On now: the same rule as the home card (eventtime.ts). */
const isOn = (e: Timed): boolean => eventIsOn(e);

/** The line about the event this deployment runs at, in the same words the home card uses ("On now"), whether or not it is in this graph. */
export function homeEventLine(ev: Pick<AtEvent, 'name' | 'startsAt' | 'endsAt' | 'kind' | 'place'> | null, now = Date.now()): string {
  if (!ev || !ev.startsAt) return '';
  const range = torontoRange(ev.startsAt, ev.endsAt) ?? '';
  const state = eventIsOn(ev, now) ? 'is ON NOW (it has not ended; never say it is over)' : eventEnded(ev, now) ? 'has ended' : 'is coming up';
  return `The event this app runs at: ${ev.name}${range ? `, ${range}` : ''}${ev.place ? ` at ${ev.place}` : ''}. It ${state}. Bring it up only when the user asks about it: a question about another event or place (named, or the one in "The user is asking about") is about that one, never this one.`;
}

function systemPrompt(g: Graph, chips: NodeRef[], home: AtEvent | null = null): string {
  const me = g.people[g.meId];
  const evs = Object.values(g.events).sort((a, b) => (b.startsAt ?? '').localeCompare(a.startsAt ?? '')).slice(0, 14)
    .map((e) => `${e.id} | ${e.name} | ${torontoRange(e.startsAt, e.endsAt) ?? 'undated'} | ${g.places[e.placeId ?? '']?.name ?? 'no place'}${isOn(e) ? ' | ON NOW' : ''}`);
  const pls = Object.values(g.places).slice(0, 10).map((p) => `${p.id} | ${p.name} | ${p.kind}`);
  return [
    'You are Doors, a companion that opens doors, working over one person\'s graph of events and people built only from public pages.',
    `The user is ${me?.name ?? 'the user'} (id ${g.meId}). Today is ${torontoDate(new Date().toISOString())} (Toronto time; all dates are Toronto dates; when you write a date use the startsLocal text of the event, never the UTC date). Their network has ${networkSize(g)} people (not counting the user), ${Object.keys(g.events).length} events, ${Object.keys(g.places).length} places; use these exact numbers for the size of their network.`,
    `Events (id | name | when, Toronto time | place):\n${evs.join('\n')}\nPlaces (id | name | kind):\n${pls.join('\n')}`,
    homeEventLine(home),
    chips.length ? `The user is asking about: ${chips.map((c) => `${c.kind} ${c.id} (${nameOf(g, c)})`).join(', ')}.` : '',
    'How to work: first decide what you need, then call ALL the tools for it in ONE step (parallel calls: graph tools, search_sources over the pages already read, and ask_swarm when a fact needs fresh reading); use a second step only for follow-up lookups the first results point to; then answer. Every claim (name, company, number, date, relationship) must come from a tool result; anything you cannot find, say so in one plain line and offer the next step (show on the map, draft a message, research it). No apologies, no comments on your own answer.',
    'Rules: use tools to look things up, then finish by calling `answer`. Use only ids returned by tools or listed above. Prefer components over prose: any prose is at most two sentences. Never invent facts: every reason must come from tool results. If the graph has little to say, say so honestly in one sentence.',
    'Pick blocks: a single person or "intro me to X" -> intro (call shared_history first). "who should I team with / meet" -> people with a reason each. "who can get me to X" -> path (and door if X is a place/event/company). "who can get me in/hired at <place>" -> door. Schedule questions -> schedule. To go somewhere on the map -> flyTo. Adding an event link or open-web research -> confirm block. Message requests -> draft.',
    'Skill questions ("who is good at X"): call search_sources 2-3 times IN THE SAME STEP (parallel tool calls), e.g. "computer vision", "opencv OR yolo OR image recognition"); each hit lists the people tied to that page. Answer with a people block of those people (known ones first), each reason naming the project title from the hit. Never answer with text alone when hits have people.',
    'When the graph tools leave a factual question unanswered (what someone built, where they work or study, who ran an event), call ask_swarm once with the question; use only answers it returns, each with its source.',
    'Event names are loose: "HackAI" means "HackAI Toronto @ StanHQ". For any question about an event by name, call find_event first. Never say you cannot find an event without calling find_event. If it is on now, say so.',
    'Team-up questions ("I\'m at X, who should I team with"): call people_at on the event the user names or is asking about (listed above); only when they name none, the one on now; rank people marked here:true first, then by projects/hackathonsEntered/shared history; every reason names a concrete project, hackathon or shared event from the tool result, one line each.',
    'Never state hours or days spent together (event lengths are not time together); say how many events you shared, e.g. "2 events together".',
    'Never use gendered pronouns (he, she, him, her) unless a source says so: use the person\'s first name or "they". Never state that anyone has agreed to, accepted or is passing on an introduction.',
    'Message requests: call draft_message with the user\'s topic (e.g. topic "a job at Aucctus"), then answer with a draft block with the same toId, aboutId and topic. The draft is researched and checked: never describe, judge or criticise it, never say it is generic or missing something, and never add a callout about it. Your text only says who it is to and what it asks, in one sentence.',
    'Every number you state must be a count from a tool result (connectionCount, mutualWithYou, eventsTogether, registeredCount, publicCount, people listed): never estimate, never count a list you were not given whole. When an event has a start and an end, give both (the when text), never only "started".',
    'Never mention tools, ids, nodes or how the graph is stored (no "not a place in the graph", "door lookups", "the graph tools", "the swarm", "stored pages"); if you have nothing on something, say so in one plain line ("I don\'t know what X is working on now") and give the one useful thing you do have (their latest public project, a tie, a next step). Keep answers to two or three short sentences.',
    'Always give up to 3 followUps that fit what you showed, written as the user would ask them (use "I", "my", "me"; never the user\'s name).',
  ].filter(Boolean).join('\n\n');
}

export const CHAT_DEADLINE_MS = 25_000;

/** Guard: an answer always opens with a sentence. */
const leaded = (d: unknown, g?: Graph): unknown => {
  const a = d as { blocks?: Block[] } | null;
  return a && Array.isArray(a.blocks) && a.blocks.length ? { ...a, blocks: ensureLead(a.blocks, g) } : d;
};
const NAME_STOP = new Set(['what', 'who', 'whos', 'how', 'tell', 'draft', 'write', 'show', 'find', 'is', 'does', 'did', 'can', 'could', 'should', 'when', 'where', 'why', 'which', 'introduce', 'intro', 'message', 'hey', 'so', 'and', 'the', 'i', 'my', 'me', 'hackai', 'toronto', 'waterloo', 'google', 'shopify', 'rbc', 'cohere', 'publicus']);
/** One person row by exact full name for a capitalised two- or three-word name the graph does not have; null when none or ambiguous. */
async function namedOutsider(g: Graph, text: string): Promise<Person | null> {
  const known = Object.values(g.people).map((p) => p.name.toLowerCase());
  for (const m of text.matchAll(/\b[A-Z][\p{L}'’-]+(?:\s+[A-Z][\p{L}'’-]+){1,3}\b/gu)) {
    let words = m[0].split(/\s+/);
    while (words.length && NAME_STOP.has(words[0].toLowerCase().replace(/['’]/g, ''))) words = words.slice(1);
    words = words.map((w) => w.replace(/['’]s$/, ''));
    if (words.length < 2 || words.length > 3 || words.some((w) => NAME_STOP.has(w.toLowerCase()))) continue;
    const nm = words.join(' ');
    if (known.some((k) => k === nm.toLowerCase() || k.startsWith(nm.toLowerCase() + ' '))) return null;
    const rows = await sql()`select * from people where lower(name) = ${nm.toLowerCase()} and not hidden and confidence >= 0.6 order by (devpost is not null) desc, (github is not null) desc, confidence desc limit 5`;
    if (!rows.length) continue;
    return personOf(rows[0]);
  }
  return null;
}

export async function runChat(a: { sessionId: string; text: string; chips: NodeRef[]; signal?: AbortSignal; demo?: boolean; context?: ChatContext | null; view?: ViewRef | null; viewFirst?: boolean }, emitRaw: Emit): Promise<void> {
  // Redacted placeholder titles never reach the user, whatever code or model wrote the text.
  let leadGraph: Graph | undefined;
  // Composable blocks are validated here, whoever wrote them: an invalid one is dropped, never sent.
  // the companion's next door closes every answer (from the cached briefing; never waits for it)
  void briefingFor(a.sessionId, undefined, !!a.demo).catch(() => null);
  const nextDoor = (d: unknown): unknown => {
    const x = d as Answer | null;
    if (!x || !Array.isArray(x.blocks) || !x.blocks.length || x.blocks.some((b) => b.type === 'chips' || b.type === 'doors')) return d;
    const chips = nextDoorChips(cachedBriefing(a.sessionId, !!a.demo), a.text, x.blocks);
    return chips ? { ...x, blocks: [...x.blocks, chips] } : d;
  };
  // Every answer also carries mentions [{name, id, kind}] and people {name: id}: each person named in its text, for the UI to link.
  const withMentions = (d: unknown): unknown => {
    const x = d as Answer | null;
    return x && Array.isArray(x.blocks) ? { ...x, ...mentionsOf(x, leadGraph?.people ?? {}) } : d;
  };
  // ... and the people, events and places it was about (`context`), which the client sends back with the next question
  const withContext = (d: unknown): unknown => { const x = d as Answer | null; return x && Array.isArray(x.blocks) ? { ...x, context: contextOf(x.blocks) } : d; };
  const emit: Emit = (ev, d) => emitRaw(ev, ev === 'answer' ? withContext(withMentions(polishAnswer(leaded(sanitizeBlocks(scrubRedacted(nextDoor(d)), leadGraph), leadGraph), leadGraph))) : ev === 'lead' ? polishAnswer({ blocks: [{ type: 'text', text: (scrubRedacted(d) as { text: string }).text }], followUps: [] }, leadGraph).blocks[0] : d);
  const step = (s: Step) => emit('step', s);
  step({ tool: 'graph', label: 'Reading your graph', nodes: [] });
  const g0 = await loadGraph(a.sessionId);
  // A person page can be open on someone who is not on your map yet: they join this answer's graph (a copy) so "they" still means them.
  const viewId = a.view?.kind === 'person' && !(a.view.id in g0.people) ? a.view.id : null;
  const outsider = viewId ? await sql()`select * from people where id = ${viewId} and not hidden`.then((r) => (r[0] ? personOf(r[0]) : null)).catch(() => null) : null;
  // A full name that is not on your map ("What is Braydon Wang working on?"): the public person row, when exactly one name matches.
  const named = !outsider && !a.chips.length ? await namedOutsider(g0, a.text).catch(() => null) : null;
  const extra = outsider ?? named;
  const g: Graph = extra ? { ...g0, people: { ...g0.people, [extra.id]: extra } } : g0;
  leadGraph = g;
  let text = a.text.trim();
  // Follow-ups: "them", "he", "this event", "there" resolve, in code, to the last answer's people or what is open on screen.
  const resolved = a.chips.length ? null : resolveFollowUp(text, g, a.context, a.view, !!a.viewFirst);
  if (resolved) {
    text = resolved.text;
    a = { ...a, chips: resolved.refs as NodeRef[] };
  }

  // A pasted link skips the model.
  if (/^https?:\/\/\S+$/.test(text)) {
    const spec = classifyUserEventUrl(text);
    const dupe = spec && Object.values(g.events).find((e) => e.url === (spec.payload.url as string | undefined) || e.url.replace(/\/$/, '') === text.replace(/\/$/, ''));
    const answer: Answer = dupe
      ? { blocks: [{ type: 'text', text: `${dupe.name} is already in your world.` }, { type: 'event', eventId: dupe.id, note: 'Already added.' }], followUps: [`Who is at ${dupe.name}?`, 'Who should I meet there?', 'Who can get me in?'] }
      : spec
      ? { blocks: [{ type: 'confirm', action: 'add_event', label: `Add ${text.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60)} to your world?`, payload: { url: text } }], followUps: [] }
      : { blocks: [{ type: 'text', text: 'That does not look like an event link.' }], followUps: [] };
    emit('answer', answer); emit('done', {}); return;
  }

  // StreetPass: "Who did I meet today?", "Who did I cross paths with?", "Draft a follow-up to <name>" (the only answers that see sample passes).
  const sp = await streetPassAnswer(g, text, step, Date.now(), !!a.demo, a.sessionId).catch((e) => { console.error('streetpass answer failed', String(e)); return null; });
  if (sp) { emit('answer', { ...sp, blocks: insertAfter(sp.blocks, 'text', passStats(sp.blocks)) } satisfies Answer); emit('done', {}); return; }

  // Follow-ups and person questions answered from the graph: show them on the map, what do they do / what has X built, how do I know X,
  // strongest connections, network size, my events, calendar, when is X.
  const fu = await followUpAnswer(g, text, a.chips.filter((c) => c.kind !== 'company'), a.sessionId, step).catch((e) => { console.error('follow-up answer failed', String(e)); return null; });
  if (fu) { emit('answer', fu); emit('done', {}); return; }

  // "Who have I built the most with?": teammate edges grouped by person, counted in code (no model, no invented figures).
  if (BUILT_MOST_RE.test(text) && !TEAM_RE.test(text)) {
    const by = new Map<string, { titles: Set<string>; url: string }>();
    for (const e of g.edges) {
      if (e.kind !== 'teammate' || e.src.kind !== 'person' || e.dst.kind !== 'person') continue;
      const other = e.src.id === g.meId ? e.dst.id : e.dst.id === g.meId ? e.src.id : null;
      if (!other || !(other in g.people)) continue;
      const title = e.evidence.match(/"([^"]+)"/)?.[1] ?? e.evidence;
      const cur = by.get(other) ?? { titles: new Set<string>(), url: e.sourceUrl };
      cur.titles.add(title); by.set(other, cur);
    }
    // Real shared projects first, then real shared events (both counted from the graph), then name.
    const evCount = new Map([...by.keys()].map((id) => [id, sharedHistory(g, g.meId, id).events.length] as const));
    const ranked = [...by].sort((x, y) => y[1].titles.size - x[1].titles.size || (evCount.get(y[0]) ?? 0) - (evCount.get(x[0]) ?? 0) || (g.people[x[0]]?.name ?? '').localeCompare(g.people[y[0]]?.name ?? '')).slice(0, 5);
    if (ranked.length) {
      step({ tool: 'shared_history', label: 'Counting the projects you built with each teammate', nodes: ranked.map(([id]) => ({ kind: 'person' as const, id })) });
      const n = (t: Set<string>, id: string) => `${t.size} project${t.size === 1 ? '' : 's'}${evCount.get(id) ? `, ${evCount.get(id)} event${evCount.get(id) === 1 ? '' : 's'} together` : ''}`;
      const answer: Answer = {
        blocks: [
          { type: 'text', text: `You have built the most with ${ranked.slice(0, 3).map(([id, v]) => `${g.people[id].name} (${n(v.titles, id)})`).join('; ')}.` },
          { type: 'people', title: 'Built the most with', people: ranked.map(([id, v]) => ({ personId: id, reason: `Built ${[...v.titles].slice(0, 4).map((t) => `"${t}"`).join(', ')} together${evCount.get(id) ? `; ${evCount.get(id)} event${evCount.get(id) === 1 ? '' : 's'} together` : ''}`, sourceUrl: v.url })) },
          ...[sharedTimeline(g, ranked.map(([id]) => id))].filter((b): b is Block => !!b),
        ],
        followUps: [`How do ${firstName(g.people[ranked[0][0]].name)} and I connect?`, 'Who should I meet next?'],
      };
      emit('answer', answer); emit('done', {}); return;
    }
  }

  // "How do I get introduced to X?": the strongest route (teammates first) in code, with the bridge as the intro card; the draft goes to the bridge.
  const introQ = INTRO_RE.test(text) ? /(?:introduced|intro'?d|introduce me) to\s+(.+?)\s*[?.!]*$/i.exec(text)
    : /^(?:please\s+)?(?:write|draft|get)\s+(?:me\s+)?(?:an?\s+)?intro(?:duction)?\s+to\s+(.+?)\s*[?.!]*$/i.exec(text);
  if (introQ) {
    const target = findPersonLoose(g, introQ[1]);
    const c = target ? describeConnection(g, g.meId, target.id) : null;
    if (target && c) {
      step({ tool: 'path_between', label: `Finding the best route to ${firstName(target.name)}`, nodes: [{ kind: 'person', id: g.meId }, ...c.steps.map((s) => ({ kind: 'person' as const, id: s.personId }))] });
      const via = c.steps.length > 1 ? g.people[c.steps[0].personId] : null;
      const route: Answer = { blocks: introBlocks(g, target, c.steps, c.strength), followUps: via ? [`How do ${firstName(via.name)} and ${firstName(target.name)} connect?`, 'Who should I meet next?'] : ['Who should I meet next?'] };
      // The route first (no wait), then the same answer with the draft in it: to the bridge about the target, or to the target when direct.
      emit('answer', route);
      // Direct: a note to them introducing yourself (they asked to meet them, not to catch up).
      const draft = await draftBlock({ g, sessionId: a.sessionId, drafts: new Map() }, { to: via ?? target, about: via ? target : null, ask: via ? { kind: 'intro', topic: target.name } : { kind: 'meet', topic: null } }, step).catch((e) => { console.error('intro draft failed', String(e)); return null; });
      if (draft) emit('answer', { ...route, blocks: [...route.blocks, draft] } satisfies Answer);
      emit('done', {}); return;
    }
  }

  // "Draft a message to X" / "... asking for an intro to Y" / "... about a job at <company>": research, then a grounded draft, in one answer.
  const team = TEAM_PURPOSE_RE.exec(text);
  const dq = DRAFT_RE.exec(team ? text.slice(0, team.index) : text);
  if (dq) {
    const ans = await draftRequest(g, a.sessionId, dq[1], dq[2] ?? null, team, step, a.chips).catch((e) => { console.error('draft request failed', String(e)); return null; });
    if (ans) { emit('answer', ans); emit('done', {}); return; }
  }

  // "What's coming up?": what is on now or upcoming in the user's own graph first, then a few upcoming city hackathons.
  if (COMING_UP_RE.test(text)) {
    step({ tool: 'upcoming_events', label: 'Looking at what is on now and coming up', nodes: [] });
    const now = Date.now();
    const mine = Object.values(g.events).filter((e) => e.startsAt && eventEnd(e) >= now).sort((x, y) => Number(isOn(y)) - Number(isOn(x)) || Date.parse(x.startsAt!) - Date.parse(y.startsAt!)).slice(0, 8);
    const mineIds = new Set(mine.map((e) => e.id));
    const city = (await listCityEvents({ from: new Date(now).toISOString(), to: new Date(now + 120 * 86400_000).toISOString(), sessionId: a.sessionId }).catch(() => [])).filter((e) => e.hackathon && !e.mine && !mineIds.has(e.id) && inPersonUpcoming(e, now)).sort((x, y) => Date.parse(x.startsAt!) - Date.parse(y.startsAt!)).slice(0, 5);
    const lines = mine.map((e) => `${e.name}${isOn(e) ? ' (on now)' : ` (${(torontoDateTime(e.startsAt, e.endsAt) ?? '').replace(/, \d{4}/, '')})`}`);
    const blocks: Block[] = [{ type: 'text', text: mine.length ? `In your world: ${lines.slice(0, 4).join('; ')}${mine.length > 4 ? ` and ${mine.length - 4} more` : ''}.` : city.length ? 'Nothing in your own world is coming up; here are upcoming Toronto hackathons.' : 'Nothing is coming up in your world or in the Toronto hackathon list.' }];
    if (mine.length) blocks.push({ type: 'schedule', title: 'On now and coming up for you', items: mine.map((e) => ({ eventId: e.id, peopleIds: [] })) });
    if (city.length) blocks.push({ type: 'cityEvents', title: 'Upcoming Toronto hackathons', events: city });
    emit('answer', { blocks, followUps: ['What hackathons are coming up?', 'Who should I meet next?'] } satisfies Answer); emit('done', {}); return;
  }

  // "What's on in Toronto this week?" / "What hackathons are coming up?": the city layer, no model.
  const cq = parseCityQuestion(text);
  if (cq) {
    step({ tool: 'city_events', label: 'Looking through Toronto tech events', nodes: [] });
    let events = await listCityEvents({ from: cq.from.toISOString(), to: cq.to.toISOString(), sessionId: a.sessionId });
    if (cq.hackathonsOnly) events = events.filter((e) => e.hackathon);
    events = upcomingOnly(events);
    // Hackathon questions show the next eight by date, with the area when it is not Toronto.
    const shown = events.slice(0, cq.hackathonsOnly ? 8 : 12);
    const when = (e: (typeof events)[number]) => torontoDateTime(e.startsAt, e.endsAt) ?? 'date to be confirmed';
    const answer: Answer = shown.length
      ? { blocks: [{ type: 'text', text: cq.hackathonsOnly ? `The next ${shown.length} hackathon${shown.length === 1 ? '' : 's'}${events.length > shown.length ? ` (of ${events.length})` : ''}, starting ${when(shown[0]).replace(/\.$/, '')}.` : `${events.length} tech event${events.length === 1 ? '' : 's'} in Toronto ${cq.label}${events.length > shown.length ? `, showing the first ${shown.length}` : ''}.` }, { type: 'cityEvents', title: `${cq.hackathonsOnly ? 'Hackathons' : 'Tech events'} ${cq.label}`, events: shown }], followUps: ['Who is going to HackAI Toronto?', 'What hackathons are coming up?', 'Who should I meet next?'] }
      : { blocks: [{ type: 'text', text: `I don't have any Toronto tech ${cq.hackathonsOnly ? 'hackathons' : 'events'} listed ${cq.label}.` }], followUps: ['What hackathons are coming up?', "What's on in Toronto this week?"] };
    emit('answer', answer); emit('done', {}); return;
  }

  // Hackathon facts from the deep Devpost data (winners, projects, sponsors, tech, judges): no model.
  const hq = await hackFast(text, g, step).catch(() => null);
  if (hq) { emit('answer', hq); emit('done', {}); return; }

  // "Who are the judges at X?" / "who is hosting X?": the stored attendee list by role, no model. None stated: say so, and name the hosts.
  const roleQ = /\bwho (?:are|were|is|was) (?:the )?(judges?|hosts?|organi[sz]ers?)\s+(?:at|of|for)\s+(.+?)\s*[?.!]*$/i.exec(text);
  if (roleQ) {
    const words = roleQ[2].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !['the', 'a', 'an', 'this', 'that', 'event', 'hackathon'].includes(w));
    const inG = words.length ? Object.values(g.events).find((e) => words.every((w) => e.name.toLowerCase().includes(w))) : undefined;
    const ev = inG ? { id: inG.id, name: inG.name } : (await findEventsByWords(words, 1).catch(() => []))[0];
    const list = ev ? await listAttendees(ev.id, { limit: 200 }).catch(() => null) : null;
    if (ev && list) {
      const role = /^judge/i.test(roleQ[1]) ? 'judge' : 'host';
      step({ tool: 'attendees', label: `Looking up the ${role}s of ${ev.name}`, nodes: inG ? [{ kind: 'event', id: ev.id }] : [] });
      const of = (r: string) => list.attendees.filter((x) => x.role === r && x.personId !== g.meId);
      const rows = of(role), hosts = of('host');
      const row = (x: (typeof rows)[number]) => ({ personId: x.personId, reason: `${x.role === 'judge' ? 'Judge' : 'Host'} at ${ev.name}`, sourceUrl: x.source || null });
      const names = (xs: typeof rows) => xs.slice(0, 3).map((x) => x.name).join(xs.length === 2 ? ' and ' : ', ');
      const answer: Answer = rows.length
        ? { blocks: [{ type: 'text', text: `${rows.length} ${role}${rows.length === 1 ? '' : 's'} at ${ev.name} on its public pages: ${names(rows)}${rows.length > 3 ? ` and ${rows.length - 3} more` : ''}.` }, { type: 'people', title: `${role === 'judge' ? 'Judges' : 'Hosts'} at ${ev.name}`, people: rows.slice(0, 12).map(row) }], followUps: [`Who is at ${ev.name}?`, `Who should I team with at ${ev.name}?`] }
        : { blocks: [{ type: 'text', text: `${ev.name}'s public pages don't name its ${role}s yet.${role === 'judge' && hosts.length ? ` Its host${hosts.length === 1 ? ' is' : 's are'} ${names(hosts)}, who would know.` : ''}` }, ...(role === 'judge' && hosts.length ? [{ type: 'people' as const, title: `Hosts at ${ev.name}`, people: hosts.slice(0, 6).map(row) }] : [])], followUps: [`Who is at ${ev.name}?`, ...(hosts[0] ? [`Draft a message to ${hosts[0].name}`] : [])] };
      emit('answer', answer); emit('done', {}); return;
    }
  }

  // "Who is at X?" / "Who else is registered for X?": the stored attendee list (hosts, judges, project teams, public guests), no model.
  const atQ = /\bwho(?:'s| is| are| else is| else are)?\s+(?:else\s+)?(?:registered|going|attending|at|coming|signed up|joining)(?:\s+(?:for|to|at))?\s+(.+?)\s*[?.!]*$/i.exec(text)
    ?? /\bhow many (?:people|hackers|attendees|participants|folks)?\s*(?:are|have|were|is)?\s*(?:registered|going|attending|signed up|coming|at|there at|in)(?:\s+(?:for|to|at|in))?\s+(.+?)\s*[?.!]*$/i.exec(text);
  if (atQ && !/\b(?:meet|know|connect)\b/i.test(text)) {
    const words = atQ[1].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !['the', 'a', 'an', 'this', 'that', 'event', 'hackathon', 'there', 'here', 'right', 'now'].includes(w));
    const inG = words.length ? Object.values(g.events).find((e) => words.every((w) => e.name.toLowerCase().includes(w))) : undefined;
    const ev = inG ? { id: inG.id, name: inG.name } : (await findEventsByWords(words, 1).catch(() => []))[0];
    const list = ev ? await listAttendees(ev.id, { limit: 200 }).catch(() => null) : null;
    if (ev && list) {
      step({ tool: 'attendees', label: `Looking up who is at ${ev.name}`, nodes: inG ? [{ kind: 'event', id: ev.id }] : [] });
      const count = (r: string) => list.attendees.filter((x) => x.role === r).length;
      const door = inG ? computeDoor(g, { kind: 'event', id: ev.id }) : null;
      const tier = new Map<string, number>();
      door?.known.forEach((r) => tier.set(r.personId, 0)); door?.oneHop.forEach((r) => tier.set(r.personId, 1));
      const rank = { host: 0, judge: 1, participant: 2, guest: 2 } as const;
      const shown = list.attendees.filter((x) => x.personId in g.people && x.personId !== g.meId)
        .sort((x, y) => rank[x.role] - rank[y.role] || (tier.get(x.personId) ?? 2) - (tier.get(y.personId) ?? 2)).slice(0, 12);
      const why = (x: (typeof shown)[number]) => (x.role === 'host' ? `Hosts ${ev.name}` : x.role === 'judge' ? `Judge at ${ev.name}` : x.role === 'guest' ? (POST_PRESENCE.test(x.evidence) ? x.evidence : `Public guest of ${ev.name}`) : `Has a project at ${ev.name}`) + (tier.get(x.personId) === 0 ? '; someone you know' : tier.get(x.personId) === 1 ? '; one hop away' : '');
      const parts = [count('host') ? `${count('host')} host${count('host') === 1 ? '' : 's'}` : '', count('judge') ? `${count('judge')} judge${count('judge') === 1 ? '' : 's'}` : '', count('participant') + count('guest') ? `${count('participant') + count('guest')} with a project, on the public guest list${list.attendees.some((x) => POST_PRESENCE.test(x.evidence)) ? ' or in a public post' : ''}` : ''].filter(Boolean);
      const regN = (inG ? g.events[inG.id]?.attendeeCount : null) ?? list.registeredCount;
      const reg = regN ? ` ${regN} registered in total; the full registration list is not public.` : '';
      const answer: Answer = list.total
        ? { blocks: [{ type: 'text', text: /^\s*how many\b/i.test(text) && regN
            // "how many registered": the registration count first, then who of them is public
            ? `${regN} people registered for ${ev.name}; the full list is not public. ${list.total} ${list.total === 1 ? 'is' : 'are'} tied to it publicly: ${parts.join(', ')}.`
            : `${list.total} ${list.total === 1 ? 'person is' : 'people are'} tied to ${ev.name} publicly: ${parts.join(', ')}.${reg}` }, ...(shown.length ? [{ type: 'people' as const, title: `At ${ev.name}`, people: shown.map((x) => ({ personId: x.personId, reason: why(x), sourceUrl: x.source })) }] : []), ...[attendeeOthers(list.attendees, new Set(shown.map((x) => x.personId)), g.meId, list.total)].filter((b): b is Block => !!b)], followUps: [`Who can get me into ${ev.name}?`, `Who should I team up with at ${ev.name}?`, "What's on in Toronto this week?"] }
        : { blocks: [{ type: 'text', text: `I don't have a public list of people for ${ev.name}.${reg}` }], followUps: [`What are people posting from ${ev.name}?`, "What's on in Toronto this week?"] };
      emit('answer', answer); emit('done', {}); return;
    }
  }

  // Posts by or with a person, and who posts most from an event: stored public posts and their handle links, no model.
  const social = await socialAnswer(g, text, step).catch(() => null);
  if (social) { emit('answer', social); emit('done', {}); return; }

  // "What are people posting from HackAI?": public posts stored for the event, no model.
  const pq = /\b(?:posting|posted|sharing|filming|reels?|videos?|posts?|instagram|tiktok)\b[^?]*?\b(?:from|at|about|of|for)\s+(.+?)\s*[?.!]*$/i.exec(text);
  if (pq) {
    const words = pq[1].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !['the', 'a', 'an', 'this', 'that', 'event', 'hackathon', 'today', 'right', 'now'].includes(w));
    const inG = words.length ? Object.values(g.events).find((e) => words.every((w) => e.name.toLowerCase().includes(w))) : undefined;
    const ev = inG ? { id: inG.id, name: inG.name } : (await findEventsByWords(words, 1).catch(() => []))[0];
    if (ev) {
      step({ tool: 'event_posts', label: `Finding public posts about ${ev.name}`, nodes: inG ? [{ kind: 'event', id: ev.id }] : [] });
      const posts = await listPosts(ev.id, 30, /\b(?:organi[sz]ers?|official|hosts?)\b/i.test(text) ? 'organisers' : 'all');
      const answer: Answer = posts.length
        ? { blocks: [{ type: 'text', text: `${posts.length} public post${posts.length === 1 ? '' : 's'} about ${ev.name}.` }, { type: 'posts', eventId: ev.id, eventName: ev.name, posts }], followUps: [`Who is at ${ev.name}?`, "What's on in Toronto this week?", 'Who should I meet next?'] }
        : { blocks: [{ type: 'text', text: `I haven't found public posts about ${ev.name} yet.` }], followUps: [`Who is at ${ev.name}?`, "What's on in Toronto this week?"] };
      emit('answer', answer); emit('done', {}); return;
    }
  }

  // "Who should I team with at X?": fixed structure built in code from the graph (no model) when X is in the graph.
  if (TEAM_RE.test(text) && !BUILT_MOST_RE.test(text)) {
    const tev = eventFromTeamUp(g, text);
    if (tev) {
      step({ tool: 'people_at', label: `Looking at who is at ${tev.name}`, nodes: [{ kind: 'event', id: tev.id }] });
      const tFollow = [`Who can get me into ${tev.name}?`, "What's coming up?", 'Who have I built the most with?'];
      const tBlocks = teamUpBlocks(g, tev);
      emit('answer', { blocks: [...tBlocks, ...[teamUpChips(g, tev, tBlocks, tFollow)].filter((b): b is Block => !!b)], followUps: tFollow } satisfies Answer); emit('done', {}); return;
    }
  }

  // "How do A and B connect?": the route between those two people, in a sentence the code writes.
  const conn = CONNECT_RE.exec(text);
  if (conn) {
    const pa = findPersonLoose(g, conn[1]), pb = findPersonLoose(g, conn[2]);
    if (pa && pb && pa.id !== pb.id) {
      const c = describeConnection(g, pa.id, pb.id);
      step({ tool: 'path_between', label: `Tracing a route between ${firstName(pa.name)} and ${firstName(pb.name)}`, nodes: [{ kind: 'person', id: pa.id }, ...(c?.steps ?? []).map((s) => ({ kind: 'person' as const, id: s.personId }))] });
      const answer: Answer = c
        ? { blocks: insertAfter([{ type: 'text', text: c.text }, { type: 'path', toId: pb.id, fromId: pa.id, steps: c.steps }], 'path', compareTwo(g, pa.id, pb.id)), followUps: [`Intro me to ${firstName(pb.name)}`, `What have ${firstName(pa.name)} and I built together?`, `Who else is close to ${firstName(pa.name)}?`] }
        : { blocks: [{ type: 'text', text: `I can't find a link between ${pa.name} and ${pb.name} in your graph yet.` }], followUps: [`Who is close to ${firstName(pa.name)}?`, `Who is close to ${firstName(pb.name)}?`, 'Who should I meet next?'] };
      emit('answer', answer); emit('done', {}); return;
    }
  }

  // Niche questions ("who builds robotics", "fintech people in Toronto"): hackathon projects, titles and events matched by topic, ranked by evidence, no model.
  const niche = nicheQuestion(text);
  if (niche) {
    const r = await nicheSearch(a.sessionId, niche, g).catch(() => null);
    if (r) {
      const rows = [...r.door.known, ...r.door.oneHop, ...r.door.outside];
      step({ tool: 'niche', label: `Finding people into ${niche.label}`, nodes: rows.filter((x) => g.people[x.personId]).map((x) => ({ kind: 'person' as const, id: x.personId })) });
      const nowMs = Date.now();
      const re = nicheJsRegex(niche);
      const upcoming = r.counts.people ? (await listCityEvents({ from: new Date(nowMs).toISOString(), to: new Date(nowMs + 120 * 86400_000).toISOString(), sessionId: a.sessionId }).catch(() => [])).filter((e) => re.test(e.name) && nicheEventMatch(niche, e)).slice(0, 5) : [];
      const first1 = r.door.known[0] ?? r.door.oneHop[0] ?? r.door.outside[0];
      const blocks: Block[] = [{ type: 'text', text: nicheLead(r) }];
      if (rows.length) blocks.push({ type: 'door', door: r.door });
      if (r.projects.length) blocks.push({ type: 'list', title: `Top ${niche.label} projects`, items: r.projects.map((p) => ({ title: p.title, subtitle: p.subtitle, url: p.url })) });
      if (upcoming.length) blocks.push({ type: 'cityEvents', title: `Upcoming ${niche.label} events`, events: upcoming });
      emit('answer', { blocks, followUps: first1 ? [`Draft a message to ${first1.viaPerson?.name ?? first1.person.name} about ${niche.label}`, "What's coming up?"] : ["What's coming up?"] } satisfies Answer); emit('done', {}); return;
    }
  }
  // "Who can get me into / hired at / to X": resolve X from the graph and answer with a door block, no model round trips.
  // "Who can get me hired at <company>?" / "get me a job at <company>" / a company chip: the companies layer, no model.
  const jobPhrase = (DRAFT_ASK_RE.test(text) ? '' : companyPhrase(text) ?? JOB_RE.exec(text)?.[1] ?? DOOR_RE.exec(text)?.[1] ?? '').trim().replace(/^(?:someone|anyone|somebody|anybody|people|a person|folks)\s+(?:who works\s+)?(?:at|from|in|inside)\s+/i, '');
  const chipCompany = a.chips.length === 1 && a.chips[0].kind === 'company' ? a.chips[0] : null;
  const phraseWords = jobPhrase.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !['the', 'a', 'an'].includes(w));
  const inGraphPlace = phraseWords.length > 0 && Object.values(g.places).some((p) => phraseWords.every((w) => p.name.toLowerCase().includes(w)));
  if (chipCompany || (jobPhrase && !inGraphPlace && !Object.values(g.events).some((e) => phraseWords.length > 0 && phraseWords.every((w) => e.name.toLowerCase().includes(w))))) {
    const co = chipCompany ? await companyById(chipCompany.id).catch(() => null) : await findCompany(jobPhrase).catch(() => null);
    const door = co ? await companyDoor(a.sessionId, co.id).catch(() => null) : null;
    if (co && door) {
      step({ tool: 'door', label: `Checking who can open ${co.name}`, nodes: [] });
      const n = door.known.length + door.oneHop.length + door.outside.length;
      const { former, ...card } = door;
      const lead = companyLead(co.name, door, former.length);
      const first1 = door.known[0] ?? door.oneHop[0] ?? door.outside[0];
      const formerList: Block | null = former.length ? { type: 'list', title: `Used to work at ${co.name} or joining soon`, items: former.slice(0, 8).map((f) => ({ title: f.name, subtitle: f.text, url: f.sourceUrl || null })), ...(former.length > 8 ? { more: former.length - 8 } : {}) } : null;
      const cblocks: Block[] = [{ type: 'text', text: lead }];
      const st = n ? doorStats(door) : null;
      if (st) cblocks.push(st);
      if (n) cblocks.push({ type: 'door', door: { ...card, name: co.name } });
      if (formerList) cblocks.push(formerList);
      emit('answer', { blocks: cblocks, followUps: first1 ? [`Draft a message to ${first1.viaPerson?.name ?? first1.person.name} about a job at ${co.name}`, `Who else works at ${co.name}?`] : ["What's coming up?"] } satisfies Answer); emit('done', {}); return;
    }
  }
  const doorQ = DOOR_RE.exec(text);
  if (doorQ || a.chips.length === 1 && /\b(who can|get me)\b/i.test(text)) {
    const phrase = (doorQ?.[1] ?? '').trim();
    const words = phrase.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !['the', 'a', 'an', 'next', 'year', 'this', 'there', 'here'].includes(w));
    const match = (name: string) => words.length > 0 && words.every((w) => name.toLowerCase().includes(w));
    let target: NodeRef | null = a.chips.length === 1 && inGraph(g, a.chips[0]) ? a.chips[0] : null;
    if (!target && words.length) {
      const place = Object.values(g.places).find((p) => match(p.name) || (p.kind === 'company' && match(p.name.replace(/ hq$/i, ''))));
      const ev = Object.values(g.events).find((e) => match(e.name));
      const person = Object.values(g.people).find((p) => p.id !== g.meId && match(p.name));
      const pick = place ?? (ev ? { id: ev.id, kind: 'event' as const } : person ? { id: person.id, kind: 'person' as const } : null);
      target = place ? { kind: 'place', id: place.id } : pick ? { kind: pick.kind, id: pick.id } as NodeRef : null;
    }
    if (target && inGraph(g, target)) {
      const nm = nameOf(g, target);
      step({ tool: 'door', label: `Checking who can open ${nm}`, nodes: [target] });
      const researching = target.kind === 'place' ? await enqueue(new PgJobStore(), a.sessionId, { kind: 'place_research', key: target.id, payload: { placeId: target.id } }, 0).then((o) => o === 'queued' || o === 'attached').catch(() => false) : false;
      const door = buildDoorResponse(g, target, researching);
      const n = door.known.length + door.oneHop.length + door.outside.length;
      // An event added a moment ago may still be being read: say so instead of implying it is missing.
      const evUrl = target.kind === 'event' ? g.events[target.id]?.url : null;
      const reading = evUrl ? await sql()`select 1 from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = ${a.sessionId} and j.status in ('pending', 'running') and j.kind in ('luma_event', 'devpost_hackathon') and (j.payload->>'url' = ${evUrl} or ${evUrl} like '%' || coalesce(j.payload->>'subdomain', '~~none') || '.devpost.com%') limit 1`.then((r) => r.length > 0).catch(() => false) : false;
      const answer: Answer = {
        blocks: [
          { type: 'text', text: n ? `${doorLead(g, nm, door)}${reading ? ' I am still reading this event, so the list may grow.' : ''}` : reading ? `I am reading ${nm} now, so nobody is listed yet.` : `Nobody in your network is tied to ${nm} yet${researching ? ', so I am looking into it' : ''}.` },
          ...[n ? doorStats(door) : null].filter((b): b is Block => !!b),
          { type: 'door', door },
        ],
        followUps: n ? [`Draft a message to ${door.known[0] ? nameOf(g, { kind: 'person', id: door.known[0].personId }) : door.oneHop[0] ? nameOf(g, { kind: 'person', id: door.oneHop[0].via ?? door.oneHop[0].personId }) : 'them'}`, `Who else is tied to ${nm}?`, 'Who should I meet next?'] : ['Add an event link', 'Who is at HackAI Toronto?', 'Who should I meet next?'],
      };
      emit('answer', answer); emit('done', {}); return;
    }
  }

  const drafts = new Map<string, Draft>();
  const ctx = { g, sessionId: a.sessionId, drafts };
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: 'system', content: systemPrompt(g, a.chips, await atEventCached().catch(() => null)) },
    { role: 'user', content: text || (a.chips.length === 2 ? 'How do these two connect?' : 'Tell me about this.') },
  ];
  // A fast model answers; Sonnet is the automatic fallback (and the whole chat's model once the fast one returns a bad step).
  const fallback = process.env.OPENROUTER_MODEL ?? 'anthropic/claude-sonnet-5.5';
  // The demo questions that still need the model (team-up, introductions) stay on Sonnet; the rest may use the fast model.
  const pinned = ['team_up', 'intro'].includes(routeOf(text)) || a.chips.length > 0;
  let model = pinned ? fallback : (process.env.OPENROUTER_CHAT_MODEL ?? 'anthropic/claude-haiku-5.5');
  const sort = process.env.OPENROUTER_CHAT_SORT;
  const known = new Set(TOOLS.map((t) => (t as { function: { name: string } }).function.name));
  const badStep = (m: OpenAI.Chat.ChatCompletionMessage | undefined) => !m || (!m.tool_calls?.length && !(m.content ?? '').trim()) || !!m.tool_calls?.some((tc) => tc.type !== 'function' || !known.has(tc.function.name) || (() => { try { JSON.parse(tc.function.arguments || '{}'); return false; } catch { return true; } })());
  let final: unknown = null;
  // what the tools returned, for composing the card's layout at the end
  const toolLog: { tool: string; out: string }[] = [];
  // the card's composed layout (generative UI) needs only the question and the tool results, so it
  // starts after each round of tool calls, while the model writes its next step (a newer round replaces it)
  const composeOn = process.env.ROOMS_COMPOSE !== '0';
  let layout: { p: ReturnType<typeof composeLayout>; ac: AbortController } | null = null;
  const startLayout = () => {
    layout?.ac.abort();
    const ac = new AbortController();
    const p = composeLayout({ question: text, toolLog: [...toolLog], g, signal: AbortSignal.any([ac.signal, ...(a.signal ? [a.signal] : [])]), call: async (msgs, signal) => {
      const res = (await frontier().chat.completions.create({
        model: process.env.OPENROUTER_CHAT_MODEL ?? 'anthropic/claude-haiku-5.5', messages: msgs, temperature: 0.1, max_tokens: 500,
        reasoning: { effort: process.env.OPENROUTER_CHAT_REASONING ?? 'none' }, ...(sort ? { provider: { sort } } : {}),
      } as never, { signal, maxRetries: 0 })) as OpenAI.Chat.ChatCompletion;
      return res.choices[0]?.message?.content ?? '';
    } });
    p.catch(() => null);
    layout = { p, ac };
  };

  const started = Date.now();
  for (let i = 0; i < MAX_STEPS && !final; i++) {
    if (a.signal?.aborted) return;
    // After the deadline the model must answer with what it has.
    const last = i === MAX_STEPS - 1 || Date.now() - started > CHAT_DEADLINE_MS * 0.6;
    const call = async (mdl: string) => (await frontier().chat.completions.create({
      model: mdl, messages, tools: TOOLS, temperature: 0.2, max_tokens: 2500, reasoning: mdl === fallback ? { effort: 'low' } : { effort: process.env.OPENROUTER_CHAT_REASONING ?? 'none' }, ...(sort && mdl !== fallback ? { provider: { sort } } : {}),
      tool_choice: last ? { type: 'function', function: { name: 'answer' } } : 'auto',
    } as never, { signal: AbortSignal.any([...(a.signal ? [a.signal] : []), AbortSignal.timeout(Math.max(3000, CHAT_DEADLINE_MS - (Date.now() - started)))]) })) as OpenAI.Chat.ChatCompletion;
    let msg: OpenAI.Chat.ChatCompletionMessage | undefined;
    try { msg = (await call(model)).choices[0]?.message; } catch (e) { if (a.signal?.aborted || model === fallback) throw e; msg = undefined; }
    if (badStep(msg) && model !== fallback) { model = fallback; msg = (await call(model)).choices[0]?.message; }
    if (!msg) break;
    messages.push(msg);
    if (!msg.tool_calls?.length) { final = { blocks: [{ type: 'text', text: msg.content ?? '' }], followUps: [] }; break; }
    const results = await Promise.all(msg.tool_calls.map(async (tc) => {
      if (tc.type !== 'function') return { id: tc.id, out: '{}' };
      let args: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
      try { args = JSON.parse(tc.function.arguments || '{}'); } catch { /* empty args */ }
      if (tc.function.name === 'answer') { final = args; return { id: tc.id, out: 'ok' }; }
      try {
        const { out, label, nodes } = await runTool(ctx, tc.function.name, args);
        step({ tool: tc.function.name, label, nodes });
        const json = JSON.stringify(out).slice(0, 9000);
        toolLog.push({ tool: tc.function.name, out: json });
        return { id: tc.id, out: json };
      } catch (e) {
        return { id: tc.id, out: JSON.stringify({ error: String(e) }) };
      }
    }));
    for (const r of results) messages.push({ role: 'tool', tool_call_id: r.id, content: r.out });
    if (composeOn && !final && results.some((r) => r.out !== 'ok')) startLayout();
  }

  // Generative layout: the lead sentence goes out first (the card shows a skeleton under it); the
  // composed blocks (started above) are placed into the built answer if they are ready within the
  // budget (1.4 s past the built answer), else the card keeps its built layout.
  const rawBlocks = (final as { blocks?: unknown } | null)?.blocks;
  const rawLead = Array.isArray(rawBlocks) ? (rawBlocks[0] as { type?: unknown; text?: unknown } | undefined) : undefined;
  const composing = !!layout && toolLog.length > 0 && Array.isArray(rawBlocks) && rawBlocks.length > 0;
  // Everything the model may cite: the tool results, the question, and the names on the map. Every sentence is checked against it.
  const evidence = [text, ...toolLog.map((t) => t.out), me(g), ...Object.values(g.people).map((p) => p.name), ...Object.values(g.events).map((e) => `${e.name} ${torontoRange(e.startsAt, e.endsAt) ?? ''}`), ...Object.values(g.places).map((p) => p.name)].join('\n');
  // the lead goes out as soon as the model has written it (verified), before the cards are built (drafts and doors can take seconds)
  if (rawLead?.type === 'text' && typeof rawLead.text === 'string' && rawLead.text.trim()) {
    const lead = twoSentences(rawLead.text).split(/(?<=[.!?])\s+(?=[A-Z"“(])/).filter((x) => supported(x, evidence)).join(' ');
    if (lead) emit('lead', { text: lead });
  }
  const built = await buildAnswer(ctx, final).catch((e): Answer => { console.error('build answer failed', String(e)); return { blocks: [{ type: 'text', text: "I couldn't put that answer together; try asking it another way." }], followUps: [] }; });
  let answer = built;
  if (composing && layout && !a.signal?.aborted) {
    const r = await composeAnswer(built, (layout as { p: ReturnType<typeof composeLayout> }).p, Number(process.env.ROOMS_COMPOSE_BUDGET_MS) || undefined);
    console.log(`compose ${r.composed ? `ok [${r.answer.blocks.map((x) => x.type).join(',')}]` : `fallback (${r.reason})`}${r.repaired ? ' after repair' : ''}, waited ${r.ms} ms`, process.env.ROOMS_COMPOSE_DEBUG ? JSON.stringify(r.attempts) : '');
    // a composed number the card cannot back (a "4" above a list of 5) is dropped
    const log = toolLog.map((t) => t.out).join('\n');
    answer = { ...r.answer, blocks: r.answer.blocks.filter((b) => b.type !== 'stats' || built.blocks.includes(b) || groundedStats(b, built.blocks, log)) };
  }
  (layout as { ac: AbortController } | null)?.ac.abort();
  // verification: a sentence whose names, companies or numbers are not in the evidence is dropped before anyone sees it
  const reasonOf = (id: string) => { const t = tieSummary(tiesBetween(g, g.meId, id)); const p = g.people[id]; return t ? t.replace(/^./, (c) => c.toUpperCase()) : (p ? roleLine(p) : null) ?? 'In your network'; };
  const v = verifyAnswer(answer, evidence, reasonOf);
  if (v.dropped.length) console.log(`verify dropped ${v.dropped.length}: ${v.dropped.map((x) => JSON.stringify(x.slice(0, 120))).join(' | ')}`);
  answer = v.answer;
  emit('answer', answer);
  emit('done', {});
}

type Ctx = { g: Graph; sessionId: string; drafts: Map<string, Draft> };

async function runTool(c: Ctx, name: string, a: Record<string, any>): Promise<{ out: unknown; label: string; nodes: NodeRef[] }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const { g } = c;
  const known = knows(g);
  const P = (id: string) => g.people[id];
  const person = (id: string): NodeRef => ({ kind: 'person', id });
  switch (name) {
    case 'find_people': {
      const q = String(a.query ?? '').toLowerCase();
      const hits = Object.values(g.people).filter((p) => p.id !== g.meId && [p.name, p.headline, p.publicRole, p.devpost, p.github].some((f) => f?.toLowerCase().includes(q))).slice(0, 12);
      return { out: hits.map((p) => ({ id: p.id, name: p.name, headline: p.headline, publicRole: p.publicRole, known: known.has(p.id) })), label: `Looking for "${a.query}" in your network`, nodes: hits.map((p) => person(p.id)) };
    }
    case 'get_node': {
      const r = { kind: a.kind, id: a.id } as NodeRef;
      if (!inGraph(g, r)) return { out: { found: false, hint: 'Nothing on this yet: say so plainly, without mentioning ids or the graph.' }, label: 'Checking your network', nodes: [] };
      // the true count, even when only the first 10 are listed
      const all = g.edges.filter((e) => (e.src.id === r.id || e.dst.id === r.id));
      const edges = all.slice(0, 10).map((e) => ({ kind: e.kind, evidence: e.evidence, sourceUrl: e.sourceUrl }));
      const node = r.kind === 'person' ? g.people[r.id] : r.kind === 'event' ? { ...g.events[r.id], startsAt: undefined, endsAt: undefined, when: torontoRange(g.events[r.id].startsAt, g.events[r.id].endsAt) } : g.places[r.id];
      const byKind: Record<string, number> = {};
      for (const e of all) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
      const toMe = r.kind === 'person' && r.id !== g.meId ? { tiesWithYou: tiesBetween(g, g.meId, r.id).map((t) => ({ kind: t.kind, text: t.text, sourceUrl: t.sourceUrl })), mutualWithYou: mutualPeople(g, g.meId, r.id).length, eventsTogether: sharedHistory(g, g.meId, r.id).events.length } : {};
      return { out: { node, connectionCount: all.length, connectionsByKind: byKind, connections: edges, ...(all.length > edges.length ? { note: `Only the first ${edges.length} of ${all.length} connections are listed; say ${all.length} when giving the number.` } : {}), ...toMe }, label: `Reading ${nameOf(g, r)}`, nodes: [r] };
    }
    case 'find_event': {
      const words = String(a.query).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
      const hit = (name: string) => words.length > 0 && words.every((w) => name.toLowerCase().includes(w));
      const now = Date.now();
      const onNow = (e: Timed) => eventIsOn(e, now);
      const inGraphHits = Object.values(g.events).filter((e) => hit(e.name)).map((e) => ({ id: e.id, name: e.name, when: torontoRange(e.startsAt, e.endsAt), onNow: onNow(e), ended: eventEnded(e, now), inGraph: true, place: g.places[e.placeId ?? '']?.name ?? null, registeredCount: e.attendeeCount ?? null }));
      // only ended editions on your map: the current one (not on your map yet) is looked up too and listed first
      if (inGraphHits.some((e) => !e.ended)) return { out: inGraphHits, label: `Looking for ${a.query}`, nodes: inGraphHits.map((e) => ({ kind: 'event' as const, id: e.id })) };
      const rows = await sql()`select name, url, starts_at, ends_at, kind from events where merged_into is null and name ilike ${'%' + words.join('%') + '%'} order by starts_at desc nulls last limit 3`;
      const out = rows.map((r) => ({ name: r.name, url: r.url, when: torontoRange(r.starts_at ? new Date(r.starts_at).toISOString() : null, r.ends_at ? new Date(r.ends_at).toISOString() : null), startsLocal: torontoDateTime(r.starts_at ? new Date(r.starts_at).toISOString() : null, r.ends_at ? new Date(r.ends_at).toISOString() : null), onNow: onNow({ startsAt: r.starts_at ? new Date(r.starts_at).toISOString() : null, endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null, kind: r.kind }), inGraph: false, hint: 'Not in this graph yet: finish with a confirm block {type:"confirm",action:"add_event",label,payload:{url}}.' }));
      const newer = out.filter((e) => !inGraphHits.some((x) => x.name === e.name && x.when === e.when));
      const all = [...newer, ...inGraphHits];
      return { out: all.length ? all : { none: true }, label: `Looking for ${a.query}`, nodes: inGraphHits.map((e) => ({ kind: 'event' as const, id: e.id })) };
    }
    case 'people_at': {
      const ev = g.events[a.eventId];
      if (!ev) return { out: { error: 'unknown event' }, label: 'Checking the event', nodes: [] };
      const rows = new Map<string, string>();
      for (const e of g.edges) if (e.dst.kind === 'event' && e.dst.id === ev.id && (e.kind === 'attended' || e.kind === 'hosted') && e.src.id !== g.meId) rows.set(e.src.id, e.kind === 'hosted' ? 'host' : 'attendee');
      const digest = await projectsOf([...rows.keys()]);
      const list = [...rows].map(([id, role]) => ({ id, name: P(id)?.name, headline: P(id)?.headline, role, known: known.has(id), here: g.edges.some((x) => x.src.id === id && x.dst.id === ev.id && x.evidence === HERE_NOW), projects: digest[id]?.projects ?? [], hackathonsEntered: digest[id]?.hackathons ?? 0, sharedEventsWithMe: sharedHistory(g, g.meId, id).events.length })).filter((r) => r.name)
        .sort((x, y) => Number(y.here) - Number(x.here) || Number(y.known) - Number(x.known) || y.sharedEventsWithMe - x.sharedEventsWithMe || y.hackathonsEntered - x.hackathonsEntered).slice(0, 30);
      // Second group for team-ups: people the user already knows from past hackathons (not hosts), ranked by their Devpost projects.
      const hostIds = new Set([...rows].filter(([, role]) => role === 'host').map(([id]) => id));
      const pool = Object.keys(g.people).filter((id) => id !== g.meId && !rows.has(id) && !hostIds.has(id) && known.has(id));
      const pd = await projectsOf(pool);
      const fromPast = pool.map((id) => ({ id, name: P(id)?.name, headline: P(id)?.headline, projects: pd[id]?.projects ?? [], hackathonsEntered: pd[id]?.hackathons ?? 0, sharedEventsWithMe: sharedHistory(g, g.meId, id).events.length }))
        .filter((r) => r.name && r.projects.length).sort((x, y) => y.sharedEventsWithMe - x.sharedEventsWithMe || y.hackathonsEntered - x.hackathonsEntered).slice(0, 10);
      const pub = await listAttendees(ev.id, { limit: 1 }).catch(() => null);
      return { out: { event: ev.name, when: torontoRange(ev.startsAt, ev.endsAt), registeredCount: ev.attendeeCount ?? pub?.registeredCount ?? null, publicCount: pub?.total ?? null, namedInYourNetwork: rows.size, countsNote: 'registeredCount is how many registered (the list itself is not public); publicCount is how many people are tied to the event on public pages; namedInYourNetwork is how many of those are on the user\'s map. Never call namedInYourNetwork the number registered or the number tied publicly: say it as "N of them are on your map".', people: list, fromYourPastHackathons: fromPast, note: 'The people in `people` are confirmed at THIS event (registered with a project, hosts or judges): always list them first and ahead of anyone from fromYourPastHackathons, and give each a reason from its fields (shared past hackathons, the project, a shared teammate). Hosts (role host) are not teammates; label them as hosts. If few people have projects, give group 1 (confirmed here, ranked) then a second people block titled "From your past hackathons: likely worth a message" using fromYourPastHackathons with one-line project reasons.' }, label: `Checking who is at ${ev.name}`, nodes: [{ kind: 'event', id: ev.id }, ...list.slice(0, 8).map((p) => person(p.id))] };
    }
    case 'path_between': {
      const steps = pathBetween(g, a.fromId, a.toId);
      return { out: steps ? steps.map((s) => ({ personId: s.personId, name: P(s.personId)?.name, evidence: s.evidence, sourceUrl: s.sourceUrl })) : { path: null }, label: `Tracing a route to ${P(a.toId)?.name ?? 'them'}`, nodes: (steps ?? []).map((s) => person(s.personId)) };
    }
    case 'door': {
      const t = a.target as NodeRef;
      if (!inGraph(g, t)) return { out: { found: false, hint: 'No one is tied to it yet: say that plainly (never mention ids, the graph or door lookups).' }, label: 'Checking who can open it', nodes: [] };
      const d = computeDoor(g, t);
      const row = (r: (typeof d.known)[number]) => ({ personId: r.personId, name: P(r.personId)?.name, role: P(r.personId)?.publicRole, via: r.via ? P(r.via)?.name : null, evidence: r.evidence.map((e) => e.text).slice(0, 3) });
      return { out: { known: d.known.map(row), oneHop: d.oneHop.map(row), outside: d.outside.map(row) }, label: `Checking who can open ${nameOf(g, t)}`, nodes: [t, ...[...d.known, ...d.oneHop, ...d.outside].slice(0, 8).map((r) => person(r.personId))] };
    }
    case 'upcoming_events': {
      const now = Date.now();
      const evs = Object.values(g.events).filter((e) => Date.parse(e.endsAt ?? e.startsAt ?? '') >= now - 12 * 3600_000).sort((x, y) => (x.startsAt ?? '').localeCompare(y.startsAt ?? ''));
      const out: Record<string, unknown>[] = evs.map((e) => ({ id: e.id, name: e.name, startsAt: e.startsAt, startsLocal: torontoDateTime(e.startsAt, e.endsAt), place: g.places[e.placeId ?? '']?.name ?? null, inYourWorld: true, people: peopleAt(g, e.id, known).slice(0, 8).map((id) => ({ id, name: P(id)?.name })) }));
      // The same city source the agenda reads (next 60 days), so the answer and the agenda above it never disagree.
      const seen = new Set(evs.map((e) => e.id));
      const city = (await listCityEvents({ from: new Date(now).toISOString(), to: new Date(now + 60 * 86400_000).toISOString(), sessionId: c.sessionId }).catch(() => []))
        .filter((e) => !seen.has(e.id) && !!e.startsAt).slice(0, 15);
      for (const e of city) out.push({ id: e.id, name: e.name, startsAt: e.startsAt, startsLocal: torontoDateTime(e.startsAt, e.endsAt), place: e.placeName ?? null, inYourWorld: false, hackathon: e.hackathon, people: [] });
      return { out, label: 'Checking what is on now and coming up', nodes: evs.map((e) => ({ kind: 'event' as const, id: e.id })) };
    }
    case 'search_sources': {
      const q = String(a.query);
      const rows = await sql()`select url, title, ts_headline('english', left(coalesce(markdown, ''), 20000), websearch_to_tsquery('english', ${q}), 'MaxFragments=1,MaxWords=18') as snip
        from sources where search @@ websearch_to_tsquery('english', ${q}) order by ts_rank(search, websearch_to_tsquery('english', ${q})) desc limit 12`;
      // Tie each page to the people in the graph whose edges cite it, so skills questions can answer with people.
      const hiddenNames = (await sql()`select name from people where hidden`).map((r) => String(r.name).toLowerCase()).filter((n) => n.length >= 4);
      const clean = rows.filter((r) => { const t = `${r.title ?? ''} ${r.snip ?? ''}`.toLowerCase(); return !hiddenNames.some((n) => t.includes(n)); });
      const out = clean.map((r) => {
        const ids = new Set<string>();
        for (const e of g.edges) if (e.sourceUrl === r.url) for (const x of [e.src, e.dst]) if (x.kind === 'person' && x.id !== g.meId && g.people[x.id]) ids.add(x.id);
        const people = [...ids].slice(0, 6).map((id) => ({ id, name: P(id)?.name, known: known.has(id) }));
        return { url: r.url, title: r.title, snippet: r.snip, people };
      });
      out.sort((x, y) => Number(y.people.some((p) => p.known)) - Number(x.people.some((p) => p.known)) || y.people.length - x.people.length);
      out.splice(6);
      const nodes = out.flatMap((r) => r.people.slice(0, 3).map((p) => person(p.id))).slice(0, 8);
      return { out, label: `Searching the pages we read for "${q}"`, nodes };
    }
    case 'shared_history': {
      const h = sharedHistory(g, g.meId, a.personId);
      // event lengths are not time spent together: the model gets events and projects, never hours
      // mutual: direct ties only; eventMutual: people both were only at events with (never call them "people you both know")
      const out = { ...h, eventsTogether: h.events.length };
      return { out, label: `Reading your shared events with ${firstName(P(a.personId)?.name ?? 'them')}`, nodes: [person(a.personId), ...h.events.map((e) => ({ kind: 'event' as const, id: e.eventId }))] };
    }
    case 'draft_message': {
      const d = await getDraft(c, a.toId, a.aboutId ?? null, a.target ?? null, a.channel ?? null, typeof a.topic === 'string' && a.topic.trim() ? parseAsk(a.topic) : null);
      return { out: { ...d, note: 'Final, researched and checked draft. Show it with a draft block (same toId, aboutId, topic); do not comment on it.' }, label: `Drafting a message to ${firstName(P(a.toId)?.name ?? 'them')}`, nodes: [person(a.toId)] };
    }
    case 'ask_swarm': {
      const q = String(a.question ?? '').slice(0, 300);
      const r = await askSwarm(q, c.sessionId).catch(() => null);
      if (!r) return { out: { answers: [], note: 'The GPU agents did not answer in time; say so in one sentence or use the other tools.' }, label: 'Asking the GPU agents', nodes: [] };
      // Pages tied to people in this graph light up those people.
      const ids = new Set<string>();
      for (const f of r.findings) for (const e of g.edges) if (e.sourceUrl === f.url) for (const x of [e.src, e.dst]) if (x.kind === 'person' && x.id !== g.meId && g.people[x.id]) ids.add(x.id);
      return { out: { agents: r.agents, answers: r.findings.slice(0, 8).map((f) => ({ answer: f.answer, quote: f.quote.slice(0, 300), url: f.url, title: f.title })) },
        label: `Asked ${r.agents} agent${r.agents === 1 ? '' : 's'} on the TELUS GPU: ${r.findings.length} answer${r.findings.length === 1 ? '' : 's'} with a quote`, nodes: [...ids].slice(0, 8).map(person) };
    }
    case 'research':
      return { out: { needsConfirmation: true, hint: 'Finish with a confirm block: {type:"confirm",action:"research",label,payload:{question}}' }, label: 'Preparing a web search', nodes: [] };
    case 'add_event':
      return { out: { needsConfirmation: true, hint: 'Finish with a confirm block: {type:"confirm",action:"add_event",label,payload:{url}}' }, label: 'Preparing to add the event', nodes: [] };
    default:
      return { out: { error: `unknown tool ${name}` }, label: 'Thinking', nodes: [] };
  }
}

function peopleAt(g: Graph, eventId: string, known: Set<string>): string[] {
  const ids = new Set<string>();
  for (const e of g.edges) if (e.dst.kind === 'event' && e.dst.id === eventId && (e.kind === 'attended' || e.kind === 'hosted') && e.src.id in g.people) ids.add(e.src.id);
  return [...ids].sort((x, y) => Number(known.has(y)) - Number(known.has(x)));
}

/** "draft a message to <name>", optionally "asking for an intro to <name>" / "about <name>". */
const DRAFT_RE = /^(?:please\s+)?(?:draft|write|send)\s+(?:a\s+|an\s+)?(?:short\s+)?(?:message|note|dm|email|text)\s+to\s+(.+?)(?:\s+(?:asking\s+(?:for\s+)?(?:an?\s+)?intro(?:duction)?\s+to|about|for an intro to)\s+(.+?))?\s*[?.!]*$/i;
/** "... asking to team up", "... about teaming up", "... to team up (for X)": the stated purpose, cut off the name before matching. */
const TEAM_PURPOSE_RE = /\s+(?:asking\s+(?:them\s+|him\s+|her\s+)?(?:if they want\s+)?to|about|to|for)\s+(?:team(?:ing)?\s+up|join(?:ing)?\s+(?:my|our)\s+team|build(?:ing)?\s+together)(?:\s+(?:for|at)\s+(.+?))?\s*[?.!]*$/i;

/** A researched, checked draft block (to, about, ask, channel, body, blurb, evidence), with its research steps. */
async function draftBlock(c: Ctx, o: { to: Person; about: Person | null; ask: DraftAsk; company?: { id: string; name: string } | null; channel?: Channel | null }, step: (s: Step) => void): Promise<Extract<Block, { type: 'draft' }>> {
  const channel = o.channel ?? pickChannel(o.to, o.ask.kind === 'job' ? 'hired' : 'in');
  const r = await groundedDraft({ g: c.g, to: o.to, about: o.about, ask: o.ask, channel, company: o.company ?? null, step });
  step({ tool: 'draft_message', label: `Drafting a message to ${firstName(o.to.name)} from what I found`, nodes: [...(c.g.people[o.to.id] ? [{ kind: 'person' as const, id: o.to.id }] : []), ...(o.about && c.g.people[o.about.id] ? [{ kind: 'person' as const, id: o.about.id }] : [])] });
  if (process.env.DRAFT_DEBUG) console.error('grounded draft', JSON.stringify({ source: r.draft.source, attempts: r.attempts, ms: r.ms, problems: r.problems }));
  const target: NodeRef = o.company ? { kind: 'company', id: o.company.id } : o.about ? { kind: 'person', id: o.about.id } : { kind: 'person', id: o.to.id };
  return { type: 'draft', toId: o.to.id, aboutId: o.about?.id ?? null, target, draft: { channel: r.draft.channel, subject: r.draft.subject, body: r.draft.body, blurb: r.draft.blurb }, evidence: researchEvidence(r.research), ask: o.ask, ...(c.g.people[o.to.id] ? {} : { person: o.to }) };
}

/**
 * A draft request in code: resolves the recipient (in the graph, or a person on the company door the user was shown), the person to be
 * introduced to, and the ask (job at a company, intro, team up, question, catch-up), then researches and writes. Null: leave it to the model.
 */
async function draftRequest(g: Graph, sessionId: string, toPhrase: string, aboutPhrase: string | null, team: RegExpExecArray | null, step: (s: Step) => void, chips: NodeRef[] = []): Promise<Answer | null> {
  let to: Person | null = findPersonLoose(g, toPhrase);
  if (to && to.id === g.meId) return null;
  let about: Person | null = null;
  let ask: DraftAsk;
  const aboutPerson = aboutPhrase ? findPersonLoose(g, aboutPhrase.replace(/^(?:an?\s+)?intro(?:duction)?\s+to\s+/i, '')) : null;
  if (aboutPerson && aboutPerson.id !== g.meId && aboutPerson.id !== to?.id) { about = aboutPerson; ask = { kind: 'intro', topic: aboutPerson.name }; }
  else if (team) {
    // the event named, else the one being asked about (open on screen), else the one on now you are at
    const asked = chips.find((c) => c.kind === 'event' && c.id in g.events);
    const onNow = Object.values(g.events).find((e) => isOn(e) && g.edges.some((x) => x.src.id === g.meId && x.dst.id === e.id));
    ask = { kind: 'team', topic: null, event: team[1]?.trim() || (asked ? g.events[asked.id].name : null) || onNow?.name || null };
  } else ask = parseAsk(aboutPhrase);
  if (ask.kind === 'intro' && !about) return null;
  // A company named in the ask: the same door the UI shows (who works there, who can bridge), so a door's draft chip always drafts.
  let company: { id: string; name: string } | null = null;
  if ((ask.kind === 'job' || ask.kind === 'question') && ask.topic) {
    company = await findCompany(ask.topic).catch(() => null);
    const door = company ? await companyDoor(sessionId, company.id).catch(() => null) : null;
    if (company && door) {
      const rows = [...door.known, ...door.oneHop, ...door.outside];
      const words = toPhrase.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
      const named = (p: Person | null) => !!p && words.length > 0 && words.every((w) => p.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((x) => x === w || (w.length >= 4 && x.startsWith(w))));
      const direct = rows.find((r) => (to ? r.personId === to.id : named(r.person)));
      const hop = !direct ? door.oneHop.find((r) => (to ? r.via === to.id : named(r.viaPerson))) : undefined;
      if (direct) to = to ?? direct.person;
      else if (hop && ask.kind === 'job') { to = to ?? hop.viaPerson; about = hop.person; }
    }
  }
  if (!to) return null;
  const draft = await draftBlock({ g, sessionId, drafts: new Map() }, { to, about, ask, company }, step);
  const tf = firstName(to.name), topic = company?.name ?? ask.topic;
  const lead = ask.kind === 'job' ? (about ? `Here is a draft asking ${tf} to introduce you to ${about.name} at ${topic}.` : `Here is a draft to ${tf} about working at ${topic}.`)
    : ask.kind === 'intro' ? `Here is a draft asking ${tf} for an intro to ${about!.name}.`
    : ask.kind === 'team' ? `Here is a draft asking ${tf} to team up${ask.event ? ` for ${ask.event}` : ''}.`
    : ask.kind === 'question' ? `Here is a draft to ${tf} asking about ${topic}.` : `Here is a draft to ${to.name}.`;
  const inG = !!g.people[to.id];
  return {
    blocks: [{ type: 'text', text: `${lead} Nothing is sent.` }, draft],
    followUps: about && g.people[about.id] && inG ? [`How do ${tf} and ${firstName(about.name)} connect?`] : inG ? [`How do ${tf} and I connect?`] : company ? [`Who can get me hired at ${company.name}?`] : [],
  };
}

async function getDraft(c: Ctx, toId: string, aboutId: string | null, target: NodeRef | null, channel: Channel | null, askIn: DraftAsk | null = null): Promise<Draft> {
  const { g } = c;
  const to = g.people[toId];
  if (!to || !g.people[g.meId]) throw new Error('unknown person');
  // A person door: the recipient is the via person and the target person is who to be introduced to.
  if (!aboutId && target?.kind === 'person' && target.id !== toId && g.people[target.id]) aboutId = target.id;
  const about = aboutId && aboutId !== toId ? g.people[aboutId] ?? null : null;
  const ask: DraftAsk = about ? { kind: 'intro', topic: about.name } : askIn ?? (target && target.kind !== 'person' && inGraph(g, target) ? { kind: 'question', topic: nameOf(g, target) } : { kind: 'catchup', topic: null });
  const ch = channel ?? pickChannel(to, ask.kind === 'job' ? 'hired' : 'in');
  const key = [toId, about?.id ?? '', ask.kind, ask.topic ?? '', ask.event ?? '', ch].join('|');
  const hit = c.drafts.get(key);
  if (hit) return hit;
  const company = ask.topic && (ask.kind === 'job' || ask.kind === 'question') ? await findCompany(ask.topic).catch(() => null) : null;
  const d = (await groundedDraft({ g, to, about, ask, channel: ch, company })).draft;
  c.drafts.set(key, d);
  return d;
}

/** Validates the model's blocks, drops anything referring to ids outside the graph, and attaches server-computed data. */
export async function buildAnswer(c: Ctx, raw: unknown): Promise<Answer> {
  const { g } = c;
  const parsed = answerArgs.safeParse(raw);
  const blocksIn = parsed.success ? parsed.data.blocks : [];
  const known = knows(g);
  const out: (Block | Promise<Block | null>)[] = [];
  for (const b of blocksIn) {
    const m = modelBlock.safeParse(b);
    if (!m.success) continue;
    const x = m.data;
    switch (x.type) {
      case 'text': if (x.text.trim()) out.push({ type: 'text', text: twoSentences(x.text) }); break;
      case 'people': {
        const people = x.people.filter((p) => g.people[p.personId] && p.personId !== g.meId).slice(0, 8).map((p) => ({ personId: p.personId, reason: p.reason, sourceUrl: bestSource(g, p.personId) }));
        if (people.length) out.push({ type: 'people', title: x.title, people });
        break;
      }
      case 'intro': {
        if (!g.people[x.personId] || x.personId === g.meId) break;
        const path = pathBetween(g, g.meId, x.personId);
        out.push({ type: 'intro', personId: x.personId, why: x.why, history: sharedHistory(g, g.meId, x.personId), path: path && path.length > 1 ? path : null });
        break;
      }
      case 'path': {
        const from = x.fromId && g.people[x.fromId] ? x.fromId : g.meId;
        const steps = g.people[x.toId] ? pathBetween(g, from, x.toId) : null;
        if (steps) out.push({ type: 'path', toId: x.toId, ...(from !== g.meId ? { fromId: from } : {}), steps });
        break;
      }
      case 'event': if (g.events[x.eventId]) out.push({ type: 'event', eventId: x.eventId, note: x.note ?? null }); break;
      case 'schedule': {
        const items = x.eventIds.filter((id) => g.events[id]).sort((p, q) => (g.events[p].startsAt ?? '').localeCompare(g.events[q].startsAt ?? ''))
          .map((eventId) => ({ eventId, peopleIds: peopleAt(g, eventId, known).filter((id) => id !== g.meId).slice(0, 8) }));
        if (items.length) out.push({ type: 'schedule', title: x.title, items });
        break;
      }
      case 'place': if (g.places[x.placeId]) out.push({ type: 'place', placeId: x.placeId, note: x.note ?? null }); break;
      case 'door': {
        if (!inGraph(g, x.target)) break;
        let researching = false;
        if (x.target.kind === 'place')
          researching = ['queued', 'attached'].includes(await enqueue(new PgJobStore(), c.sessionId, { kind: 'place_research', key: x.target.id, payload: { placeId: x.target.id } }, 0).catch(() => 'capped'));
        out.push({ type: 'door', door: buildDoorResponse(g, x.target, researching) });
        break;
      }
      case 'draft': {
        if (!g.people[x.toId]) break;
        const aboutId = x.aboutId && g.people[x.aboutId] ? x.aboutId : null;
        const target = x.target && inGraph(g, x.target) ? (x.target as NodeRef) : null;
        const ask = x.topic ? parseAsk(x.topic) : undefined;
        out.push(getDraft(c, x.toId, aboutId, target, x.channel ?? null, ask ?? null).then((d): Block => ({ type: 'draft', toId: x.toId, aboutId, target, draft: { channel: d.channel, subject: d.subject, body: d.body, blurb: d.blurb }, ...(ask ? { ask } : {}) })).catch(() => null));
        break;
      }
      case 'flyTo': if (inGraph(g, x.ref)) out.push({ type: 'flyTo', ref: x.ref as NodeRef }); break;
      case 'confirm': {
        if (x.action === 'add_event' && !(typeof x.payload.url === 'string' && classifyUserEventUrl(x.payload.url))) break;
        if (x.action === 'research' && typeof x.payload.question !== 'string') break;
        out.push({ type: 'confirm', action: x.action, label: x.label, payload: x.payload });
        break;
      }
    }
  }
  let blocks = (await Promise.all(out)).filter((b): b is Block => b !== null);
  // A people block next to a door block must not repeat the door's people.
  const inDoor = new Set<string>();
  for (const b of blocks) if (b.type === 'door') for (const r of [...b.door.known, ...b.door.oneHop, ...b.door.outside]) inDoor.add(r.personId);
  if (inDoor.size) {
    blocks = blocks.flatMap((b): Block[] => {
      if (b.type !== 'people') return [b];
      const people = b.people.filter((p) => !inDoor.has(p.personId));
      return people.length ? [{ ...b, people }] : [];
    });
  }
  // a person with their own intro card is not listed again in a people list
  const carded = new Set(blocks.flatMap((b) => (b.type === 'intro' ? [b.personId] : [])));
  if (carded.size) blocks = blocks.flatMap((b): Block[] => {
    if (b.type !== 'people') return [b];
    const people = b.people.filter((p) => !carded.has(p.personId));
    return people.length ? [{ ...b, people }] : [];
  });
  // The product never criticises its own draft to the user: commentary about a draft next to it is dropped, sentence by sentence.
  if (blocks.some((b) => b.type === 'draft')) blocks = blocks.flatMap((b): Block[] => {
    if (b.type !== 'text') return [b];
    const keep = b.text.split(/(?<=[.!?])\s+/).filter((x) => !isDraftCritique(x)).join(' ').trim();
    return keep ? [{ ...b, text: keep }] : [];
  });
  if (!blocks.length) blocks.push({ type: 'text', text: 'I could not find that in your graph yet.' });
  const followUps = (parsed.success ? parsed.data.followUps ?? [] : []).filter((s) => s.trim()).slice(0, 3);
  return { blocks, followUps };
}

// ---------------------------------------------------------------- confirm

/** Performs a confirmed action. add_event: queue the page and mark the user as attending. research: search, queue up to 5 pages, wait up to 20 s. */
export async function performConfirm(sessionId: string, action: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (action === 'add_event') {
    const r = typeof payload.url === 'string' ? await addEventUrl(sessionId, payload.url) : null;
    return r ? { ok: true, ...r } : { ok: false, error: 'That does not look like an event link.' };
  }
  if (action === 'research' && typeof payload.question === 'string') {
    const hits = (await searchWeb(payload.question, 5)).filter((h) => /^https?:/.test(h.url)).slice(0, 5);
    const store = new PgJobStore();
    for (const h of hits) await enqueue(store, sessionId, { kind: 'web_page', key: h.url, payload: { url: h.url } }, 0);
    const deadline = Date.now() + 20_000;
    let finished = 0;
    while (Date.now() < deadline) {
      const jobs = await Promise.all(hits.map((h) => store.find(`web_page:${h.url}`)));
      finished = jobs.filter((j) => j && (j.status === 'done' || j.status === 'dead')).length;
      if (finished === hits.length) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return { ok: true, queued: hits.length, finished, pages: hits.map((h) => ({ url: h.url, title: h.title })) };
  }
  return { ok: false, error: 'unknown action' };
}


const STOP = new Set(['the', 'a', 'an', 'this', 'that', 'event', 'hackathon', 'there', 'at', 'in', 'for', 'of']);
/**
 * Blocks for "how do I get introduced to X": the intro card is ABOUT the target (personId = target), and its path starts with the bridge,
 * so the card's button asks the bridge for an intro to the target (never a plain catch-up with the bridge).
 */
export function introBlocks(g: Graph, target: Person, steps: PathStep[], strength: PathStrength): Block[] {
  const via = steps.length > 1 ? g.people[steps[0].personId] : null;
  const blocks: Block[] = [];
  if (via) {
    const link = linkClause('you', firstName(via.name), steps[0].evidence, g);
    const hop = linkClause(firstName(via.name), firstName(target.name), steps[1].evidence, g);
    blocks.push({ type: 'text', text: `Ask ${via.name} for the intro: ${link}, and ${hop}.${strength === 'crowd' ? ' This route is weak: it only rests on being in the same large event.' : ''}` });
    blocks.push({ type: 'path', toId: target.id, steps });
    blocks.push({ type: 'intro', personId: target.id, why: `${via.name} is the bridge to ${target.name}.`, history: sharedHistory(g, g.meId, target.id), path: steps });
  } else blocks.push({ type: 'text', text: `No introduction is needed: ${linkClause('you', firstName(target.name), steps[0].evidence, g)}.` }, { type: 'path', toId: target.id, steps });
  return blocks;
}

/** For the coming-up list: starts from now on, in person (has a place), and not a call for judges, mentors or volunteers. */
export const inPersonUpcoming = (e: { name: string; startsAt: string | null; lat: number | null; lng: number | null }, now: number) =>
  !!e.startsAt && Date.parse(e.startsAt) >= now && e.lat != null && e.lng != null && !/judges?\s+(?:needed|wanted)|mentors?\s+(?:needed|wanted)|volunteers?\s+(?:needed|wanted)|call for (?:judges|mentors|volunteers)/i.test(e.name);

const LIST_CAP = 8;
/** A list block of at most 8 items; the rest are counted in `more`. Junk titles never show. */
export function listBlock(title: string, items: { title: string; subtitle?: string | null; url?: string | null }[]): Block {
  const ok = items.filter((i) => i.title && !isJunkTitle(i.title));
  return { type: 'list', title, items: ok.slice(0, LIST_CAP).map((i) => ({ title: i.title, subtitle: i.subtitle ?? null, url: i.url ?? null })), ...(ok.length > LIST_CAP ? { more: ok.length - LIST_CAP } : {}) };
}

async function hackFast(text: string, g: Graph, step: (s: { tool: string; label: string; nodes: NodeRef[] }) => void): Promise<Answer | null> {
  const t = text.trim();
  const evOf = async (phrase: string) => {
    const words = phrase.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w));
    if (!words.length) return null;
    const inG = Object.values(g.events).find((e) => words.every((w) => e.name.toLowerCase().includes(w)));
    return inG ? { id: inG.id, name: inG.name } : (await findEventsByWords(words, 1).catch(() => []))[0] ?? null;
  };
  const when = (d: { event: { startsAt: string | null; endsAt: string | null } }) => torontoDateTime(d.event.startsAt, d.event.endsAt) ?? '';
  const text1 = (s: string, followUps: string[] = []): Answer => ({ blocks: [{ type: 'text', text: s }], followUps });
  const withList = (s: string, l: Block, followUps: string[] = []): Answer => ({ blocks: [{ type: 'text', text: s }, l], followUps });
  let m = /\bwho won\s+(.+?)\s*[?.!]*$/i.exec(t);
  if (m) {
    const ev = await evOf(m[1]); const d = ev ? await eventDetails(ev.id, { projectLimit: 1 }) : null;
    if (!ev || !d) return null;
    step({ tool: 'hackathon_winners', label: `Looking up the winners of ${ev.name}`, nodes: [] });
    if (!d.winners.length) return text1(`I have no published winners for ${ev.name} (${when(d)}).`, [`Who sponsored ${ev.name}?`]);
    const byPrize = new Map<string, string[]>(); for (const w of d.winners) (byPrize.get(w.prize) ?? byPrize.set(w.prize, []).get(w.prize)!).push(w.name);
    const won = withList(`${ev.name} (${when(d)}) had ${d.stats.projects} projects and ${byPrize.size} prize${byPrize.size === 1 ? '' : 's'} with published winners.`, listBlock(`Winners of ${ev.name}`, [...byPrize].map(([p, n]) => ({ title: p, subtitle: n.join(', ') }))), [`What did people build at ${ev.name}?`, `Who sponsored ${ev.name}?`]);
    return { ...won, blocks: insertAfter(won.blocks, 'text', { type: 'stats', title: null, items: [{ label: 'Projects', value: d.stats.projects }, { label: 'Prizes won', value: byPrize.size }, ...(d.stats.people ? [{ label: 'Builders', value: d.stats.people }] : []), ...(d.stats.registered ? [{ label: 'Registered', value: d.stats.registered }] : [])].slice(0, 4) }) };
  }
  m = /\bwhat did (?:people|everyone|folks|teams?|hackers?) (?:build|make|submit|ship)(?: at| for| in)?\s+(.+?)\s*[?.!]*$/i.exec(t);
  if (m) {
    const ev = await evOf(m[1]); const d = ev ? await eventDetails(ev.id, { projectLimit: 8 }) : null;
    if (!ev || !d || !d.projects.length) return null;
    step({ tool: 'hackathon_projects', label: `Looking at what was built at ${ev.name}`, nodes: [] });
    const items = d.projects.map((p) => ({ title: p.name, subtitle: [p.prizes.length ? `Won ${p.prizes[0]}` : null, p.tagline?.replace(/[.!]+$/, ''), p.builtWith.length ? p.builtWith.slice(0, 4).join(', ') : null].filter(Boolean).join(' · ') || null, url: p.url }));
    const lb = listBlock(`Built at ${ev.name}`, items) as Extract<Block, { type: 'list' }>;
    if (d.stats.projects > lb.items.length) lb.more = d.stats.projects - lb.items.length;
    const built = withList(`${d.stats.projects} projects were submitted to ${ev.name}; winners come first.`, lb, [`Who won ${ev.name}?`, `Who sponsored ${ev.name}?`]);
    const tech = await topTech(d.event.id).catch(() => []);
    return { ...built, blocks: insertAfter(built.blocks, 'text', rankBars('Top technologies', tech.map((x) => ({ label: x.name, value: x.projects })), 'projects')) };
  }
  m = /\b(?:who (?:sponsored|sponsors|were the sponsors of|are the sponsors of)|sponsors (?:of|for|at))\s+(.+?)\s*[?.!]*$/i.exec(t);
  if (m) {
    const ev = await evOf(m[1]); const d = ev ? await eventDetails(ev.id, { projectLimit: 1 }) : null;
    if (!ev || !d || !d.sponsors.length) return null;
    step({ tool: 'hackathon_sponsors', label: `Looking up the sponsors of ${ev.name}`, nodes: [] });
    const tiers = new Map<string, string[]>(); for (const s of d.sponsors) (tiers.get(s.tier ?? 'Sponsors') ?? tiers.set(s.tier ?? 'Sponsors', []).get(s.tier ?? 'Sponsors')!).push(s.name);
    const sp = withList(`${ev.name} had ${d.sponsors.length} sponsors.`, listBlock(`Sponsors of ${ev.name}`, [...tiers].map(([k, v]) => ({ title: k, subtitle: v.slice(0, 10).join(', ') + (v.length > 10 ? ` and ${v.length - 10} more` : '') }))), [`Who won ${ev.name}?`]);
    return { ...sp, blocks: insertAfter(sp.blocks, 'text', rankBars('Sponsors by tier', [...tiers].map(([k, v]) => ({ label: k, value: v.length })), 'sponsors')) };
  }
  m = /\bwhich hackathons (?:has|did|have)\s+(.+?)\s+(?:been to|attended|gone to|done|joined|competed in|entered)\s*[?.!]*$/i.exec(t);
  if (m) {
    const who = /^(?:i|me)$/i.test(m[1]) ? g.people[g.meId]?.name ?? '' : m[1];
    const inG = Object.values(g.people).find((x) => x.name.toLowerCase() === who.toLowerCase());
    const r = who ? await hackathonsOfPerson(who, inG?.id) : null;
    if (!r || !r.events.length) return null;
    step({ tool: 'person_hackathons', label: `Looking up ${r.person}'s hackathons`, nodes: [] });
    const self = /^(?:i|me)$/i.test(m[1]);
    const nH = `${r.events.length} hackathon${r.events.length === 1 ? '' : 's'}`;
    return withList(self ? `You have ${nH} on record; the latest is ${r.events[0].name}.` : `${r.person} has ${nH} on record.`, listBlock(self ? 'Your hackathons' : `${r.person}'s hackathons`, r.events.map((e) => ({ title: e.name, subtitle: [e.startsAt ? torontoDate(e.startsAt)?.slice(0, 7) : null, e.how].filter(Boolean).join(' · ') }))), self ? ['Who have I built the most with?', "What hackathons are coming up?"] : [`How could I meet ${r.person}?`]);
  }
  m = /\bwho (?:has|have|had)\s+(?:used|built with|worked with|shipped with)\s+(.+?)\s+(?:at|in|for)\s+(?:toronto |gta |city )?hackathons?\s*[?.!]*$/i.exec(t);
  if (m) {
    const r = await techUsers(m[1]);
    if (!r.projects) return text1(`I found no Toronto hackathon projects built with ${m[1]}.`);
    step({ tool: 'tech_search', label: `Searching hackathon projects built with ${m[1]}`, nodes: [] });
    return withList(`${r.projects} Toronto hackathon projects list ${m[1]}.`, listBlock(`Most active with ${m[1]}`, r.people.map((p) => ({ title: p.name, subtitle: p.projects.slice(0, 2).join(', ') }))), [`Who judges the most Toronto hackathons?`]);
  }
  if (/\bwho judges the most\b/i.test(t)) {
    const r = await topJudges();
    if (!r.length) return null;
    step({ tool: 'top_judges', label: 'Counting judges across Toronto hackathons', nodes: [] });
    return withList('These people have judged the most Toronto hackathons.', listBlock('Top judges', r.map((j) => ({ title: j.name, subtitle: `${j.hackathons} hackathons${j.title ? ` · ${j.title}` : ''}` }))), ['Who won Hack the Valley X?']);
  }
  return null;
}
