// The last pass over every chat answer, whoever wrote it: no gendered pronouns, follow-ups that say "you" (never the user's name), no
// internal jargon, no callout that repeats the lead, and no composed number the answer cannot back.
import type { Answer, Block } from './blocks';
import type { Graph } from './types';

const VERB_FIX: Record<string, string> = { is: 'are', was: 'were', has: 'have', does: 'do', "doesn't": "don't", "isn't": "aren't", "wasn't": "weren't", "hasn't": "haven't", "'s": "'re" };

/** Third-person singular verb to plural: builds -> build, does -> do, studies -> study, watches -> watch. */
function plainVerb(v: string): string {
  const k = v.toLowerCase();
  if (VERB_FIX[k]) return VERB_FIX[k];
  if (/(?:ss|sh|ch|x|zz|o)es$/.test(k)) return v.slice(0, -2);
  if (/[^aeiou]ies$/.test(k)) return `${v.slice(0, -3)}y`;
  if (/[^s]s$/.test(k) && k.length > 3) return v.slice(0, -1);
  return v;
}
const cap = (orig: string, rep: string) => (/^[A-Z]/.test(orig) ? rep.charAt(0).toUpperCase() + rep.slice(1) : rep);

/** Replaces he/she/him/her/his/hers with they/them/their, fixing the verb that follows ("she works" -> "they work", "he's" -> "they're"). */
export function degender(text: string): string {
  if (!/\b(?:he|she|him|her|his|hers|himself|herself)\b|\b(?:he|she)'s\b/i.test(text)) return text;
  let t = text;
  t = t.replace(/\b(he|she)('s|’s)/gi, (m) => cap(m, "they're"));
  t = t.replace(/\b(he|she)\s+(?:(always|also|often|still|never|just|really|only|usually|recently|currently|previously|now)\s+)?(is|was|has|does|doesn't|isn't|wasn't|hasn't|[a-z]{3,}s)\b/gi, (_m, p: string, adv: string | undefined, v: string) =>
    `${cap(p, 'they')} ${adv ? `${adv} ` : ''}${plainVerb(v)}`);
  // "is he", "was she", "has he", "does she" (questions): the verb agrees with "they"
  t = t.replace(/\b(is|was|has|does|isn't|wasn't|hasn't|doesn't)\s+(he|she)\b/gi, (m, v: string) => `${cap(v, ({ is: 'are', was: 'were', has: 'have', does: 'do', "isn't": "aren't", "wasn't": "weren't", "hasn't": "haven't", "doesn't": "don't" } as Record<string, string>)[v.toLowerCase()] ?? v)} they`);
  t = t.replace(/\b(he|she)\b/gi, (m) => cap(m, 'they'));
  t = t.replace(/\b(himself|herself)\b/gi, (m) => cap(m, 'themself'));
  t = t.replace(/\b(his|hers)\b/gi, (m) => cap(m, m.toLowerCase() === 'hers' ? 'theirs' : 'their'));
  // "her" before a noun is possessive (their), else an object (them)
  t = t.replace(/\bher\b(?=(\s+[A-Za-z'’-]+)|)/gi, (m, next?: string) => {
    const w = (next ?? '').trim().toLowerCase();
    const possessive = !!w && !/^(?:to|a|an|the|about|on|for|with|at|in|and|or|if|that|what|know|out|up|back|directly|first|now|again|later|too|as|from|by|over|into)$/.test(w);
    return cap(m, possessive ? 'their' : 'them');
  });
  t = t.replace(/\bhim\b/gi, (m) => cap(m, 'them'));
  return t;
}

/** The user's own name in a suggested question becomes "you" ("Who did Jacob build with?" -> "Who did you build with?"). */
export function asYou(text: string, me: string | null | undefined): string {
  if (!me) return text;
  const full = me.trim(), firstName = full.split(/\s+/)[0];
  if (firstName.length < 2) return text;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const name = `(?:${esc(full)}|${esc(firstName)})`;
  return text
    .replace(new RegExp(`\\b${name}(?:'s|’s)`, 'g'), 'your')
    .replace(new RegExp(`\\b${name}\\s+(is|was|has|does)\\b`, 'g'), (_m, v: string) => `you ${({ is: 'are', was: 'were', has: 'have', does: 'do' } as Record<string, string>)[v]}`)
    .replace(new RegExp(`\\b(?:does|did|do|has|is|can|could|should|will|would)\\s+${name}\\b`, 'g'), (m) => `${m.split(/\s+/)[0].replace(/^does$/i, 'do').replace(/^has$/i, 'have').replace(/^is$/i, 'are')} you`)
    .replace(new RegExp(`\\b${name}\\b`, 'g'), 'you')
    .replace(/^you\b/, 'You');
}

/** Sentences about the plumbing ("not a place in the graph", "door lookups don't apply", tool names) never reach the user. */
const JARGON = /\b(?:not a (?:place|node|person|event) in (?:the|your) graph|door lookups?|graph tools?|tool results?|the (?:get_node|find_people|door|people_at|search_sources|ask_swarm) tool|node ids?|(?:an?|the) id\b|in the graph as a (?:place|node)|the swarm|swarm (?:agents?|did|returned|found)|stored pages?|graph neighbou?rs?|GPU (?:agents?|lookups?|search(?:es)?|workers?)|timed out)\b/i;
export function dropJargon(text: string): string {
  const kept = JARGON.test(text) ? text.split(/(?<=[.!?])\s+/).filter((s) => !JARGON.test(s)).join(' ').trim() : text;
  // the user's word for it is the map
  return kept.replace(/\b(Y|y)our (?:session )?graph\b/g, (_m, y: string) => `${y}our map`).replace(/\b(not )?in your map\b/gi, (_m, n?: string) => `${n ?? ''}on your map`);
}

const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2));
/** True when b says mostly what a already says (a callout that repeats the lead). */
export function repeats(a: string, b: string): boolean {
  const A = words(a), B = words(b);
  if (!B.size) return true;
  let n = 0;
  for (const w of B) if (A.has(w)) n++;
  return n / B.size >= 0.6;
}

const fix = (s: string, _g?: Graph) => dropJargon(degender(s));

/**
 * Every answer passes through here before it is sent (chat.ts emit). Never changes ids, numbers, names or sources.
 */
export function polishAnswer<T>(answer: T, g?: Graph): T {
  const a = answer as unknown as Answer | null;
  if (!a || !Array.isArray(a.blocks)) return answer;
  const me = g?.people[g.meId]?.name ?? null;
  const texts: string[] = [];
  let blocks: Block[] = a.blocks.map((b): Block => {
    switch (b.type) {
      case 'text': return { ...b, text: fix(b.text, g) };
      case 'callout': return { ...b, text: fix(b.text, g), ...(b.title ? { title: degender(b.title) } : {}) };
      case 'people': return { ...b, people: b.people.map((p) => ({ ...p, reason: fix(p.reason, g) })) };
      case 'intro': return { ...b, why: fix(b.why, g) };
      case 'event': case 'place': return b.note ? { ...b, note: fix(b.note, g) } : b;
      case 'chips': return { ...b, chips: b.chips.map((c) => ({ ...c, label: asYou(degender(c.label), me).slice(0, 36), ask: asYou(degender(c.ask), me) })) };
      case 'steps': return { ...b, steps: b.steps.map((s) => ({ ...s, action: fix(s.action, g) })) };
      default: return b;
    }
  });
  // empty text left by a dropped sentence goes; a text or callout that repeats an earlier one goes
  blocks = blocks.filter((b) => {
    if (b.type !== 'text' && b.type !== 'callout') return true;
    if (!b.text.trim()) return false;
    const dup = texts.some((t) => repeats(t, b.text));
    texts.push(b.text);
    return !dup;
  });
  if (!blocks.length) blocks = [{ type: 'text', text: 'I could not find that in your graph yet.' }];
  const followUps = (a.followUps ?? []).map((f) => asYou(degender(f), me));
  return { ...a, blocks, followUps } as unknown as T;
}

/**
 * A composed stats block must be backed by the answer: each number is the length of a list the answer shows, or appears in its text, or
 * is a counted value in the tool results. Otherwise it is dropped (a "4" above a list of 5 never ships).
 */
export function groundedStats(block: Extract<Block, { type: 'stats' }>, built: Block[], toolLog: string): boolean {
  const lens = new Set<number>();
  const said = new Set<number>();
  for (const b of built) {
    if (b.type === 'people') lens.add(b.people.length);
    if (b.type === 'schedule') lens.add(b.items.length);
    if (b.type === 'list') lens.add(b.items.length + (b.more ?? 0));
    if (b.type === 'text') for (const m of b.text.matchAll(/\b\d+\b/g)) said.add(Number(m[0]));
  }
  const hasList = built.some((b) => b.type === 'people' || b.type === 'schedule' || b.type === 'list');
  return block.items.every((i) => {
    if (typeof i.value !== 'number') return true;
    if (lens.has(i.value) || said.has(i.value)) return true;
    // a counted field in the tool results, only when no list on the card could contradict it
    return !hasList && new RegExp(`"(?:\\w*(?:count|total|registered|size|together)\\w*)":${i.value}[,}]`, 'i').test(toolLog);
  });
}

// ---------------------------------------------------------------- verification of model-written text

const NUM_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const ALWAYS_OK = new Set(['you', 'your', 'the', 'here', 'there', 'this', 'that', 'these', 'those', 'they', 'their', 'and', 'but', 'not', 'yes', 'both',
  'github', 'linkedin', 'devpost', 'luma', 'instagram', 'streetpass', 'doors', 'toronto', 'ontario', 'canada', 'gta', 'swe', 'ceo', 'cto',
  'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'today', 'tomorrow', 'tonight',
  'start', 'ask', 'draft', 'message', 'show', 'nothing', 'nobody', 'none', 'most', 'some', 'many', 'every', 'each', 'all', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'for', 'with', 'from']);

/**
 * Checks one sentence a model wrote against the gathered evidence (tool results, the question, and the names on the map): every number
 * and every capitalised name in it must appear there. False when the sentence states something the evidence does not hold.
 */
export function supported(sentence: string, evidence: string): boolean {
  const ev = evidence.toLowerCase();
  for (const m of sentence.matchAll(/\b\d[\d,]*(?:\.\d+)?\b/g)) {
    const n = m[0].replace(/,/g, '');
    if (!new RegExp(`(?:^|[^\\d])${n.replace('.', '\\.')}(?:$|[^\\d])`).test(ev)) return false;
  }
  for (const m of sentence.toLowerCase().matchAll(/\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b(?=\s+(?:people|persons|events|projects|hackathons|connections|teammates|hosts|judges|times|mutual|shared|more|others|upcoming|registered))/g)) {
    const n = NUM_WORDS[m[1]];
    if (!new RegExp(`(?:^|[^\\d])${n}(?:$|[^\\d])`).test(ev) && !ev.includes(m[1])) return false;
  }
  // capitalised words that are not a lone first word of the sentence: names, companies, events
  for (const t of sentence.matchAll(/[A-Z][\p{L}'’&+-]*[\p{L}]|[A-Z]{2,}/gu)) {
    const w = t[0].replace(/['’]s$/, '');
    const lw = w.toLowerCase();
    if (ALWAYS_OK.has(lw) || lw.length < 3) continue;
    const at = t.index ?? 0;
    const atStart = at === 0 || /[.!?:;(—–-]\s*["“]?$/.test(sentence.slice(0, at));
    const nextCap = /^\s+[A-Z]/.test(sentence.slice(at + t[0].length));
    if (atStart && !nextCap) continue;
    if (!ev.includes(lw)) return false;
  }
  return true;
}

/**
 * The verification pass for MODEL answers: each sentence of each text, callout and people reason is checked against the evidence; an
 * unsupported sentence is dropped (a people row with nothing left keeps only what the graph says about them). When the lead goes, a plain
 * line takes its place. Cards built from ids (people, events, doors, drafts) are not touched.
 */
export function verifyAnswer(answer: Answer, evidence: string, fallbackReason: (personId: string) => string, plainLine = "I don't have that in your network yet."): { answer: Answer; dropped: string[] } {
  const dropped: string[] = [];
  const keep = (text: string) => text.split(/(?<=[.!?])\s+(?=[A-Z"“(])/).filter((s) => { const y = supported(s, evidence); if (!y) dropped.push(s); return y; }).join(' ').trim();
  const blocks: Block[] = [];
  answer.blocks.forEach((b, i) => {
    if (b.type === 'text') { const t = keep(b.text); if (t) blocks.push({ ...b, text: t }); else if (i === 0) blocks.push({ type: 'text', text: plainLine }); return; }
    if (b.type === 'callout') { const t = keep(b.text); if (t) blocks.push({ ...b, text: t }); return; }
    if (b.type === 'people') { blocks.push({ ...b, people: b.people.map((p) => ({ ...p, reason: keep(p.reason) || fallbackReason(p.personId) })) }); return; }
    if (b.type === 'intro') { blocks.push({ ...b, why: keep(b.why) || fallbackReason(b.personId) }); return; }
    if (b.type === 'steps') { blocks.push({ ...b, steps: b.steps.map((s) => ({ ...s, action: keep(s.action) || 'Send a short message' })) }); return; }
    blocks.push(b);
  });
  return { answer: { ...answer, blocks }, dropped };
}
