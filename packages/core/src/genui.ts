// Generative UI: composable answer blocks with a strict schema, the helpers the code fast paths use to
// add them, and `composeAnswer`, which lets the model lay out a MODEL answer from the catalog.
// Every block that reaches the browser goes through `sanitizeBlocks`: an unknown or invalid
// composable block is dropped, never rendered broken. The older block types pass through unchanged.
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { sharedHistory } from './graph';
import type { Answer, Block, DoorResponse } from './blocks';
import type { Graph, NodeRef } from './types';

const str = (max: number) => z.string().trim().min(1).max(max);
const opt = (max: number) => z.string().trim().max(max).nullish();
const ref = z.object({ kind: z.enum(['person', 'event', 'place']), id: str(80) }).strict();

export const statsSchema = z.object({
  type: z.literal('stats'),
  title: opt(60),
  items: z.array(z.object({ label: str(28), value: z.union([z.number().finite(), str(16)]), delta: opt(16), caption: opt(48) }).strict()).min(2).max(4),
}).strict();
export const timelineSchema = z.object({
  type: z.literal('timeline'),
  title: str(60),
  /** `date` is an ISO date or datetime (YYYY-MM-DD...), YYYY-MM, or null when undated. */
  items: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}(-\d{2}(T[\d:.+\-Z]+)?)?$/).nullable(), title: str(80), subtitle: opt(100), url: z.string().url().max(400).nullish(), ref: ref.nullish() }).strict()).min(1).max(10),
}).strict();
export const compareSchema = z.object({
  type: z.literal('compare'),
  title: opt(60),
  left: z.object({ label: str(40), ref: ref.nullish() }).strict(),
  right: z.object({ label: str(40), ref: ref.nullish() }).strict(),
  rows: z.array(z.object({ label: str(28), left: str(60), right: str(60) }).strict()).min(1).max(6),
}).strict();
export const chipsSchema = z.object({
  type: z.literal('chips'),
  title: opt(60),
  chips: z.array(z.object({ label: str(36), ask: str(160), ref: ref.nullish() }).strict()).min(1).max(8),
}).strict();
export const barsSchema = z.object({
  type: z.literal('bars'),
  title: str(60),
  unit: opt(20),
  items: z.array(z.object({ label: str(40), value: z.number().finite().min(0), caption: opt(48) }).strict()).min(2).max(8),
}).strict();
export const CALLOUT_ICONS = ['spark', 'door', 'route', 'clock', 'warn', 'star'] as const;
export const calloutSchema = z.object({
  type: z.literal('callout'),
  icon: z.enum(CALLOUT_ICONS),
  title: opt(48),
  text: str(240),
}).strict();
export const stepsSchema = z.object({
  type: z.literal('steps'),
  title: str(60),
  /** Who to message first, second, third. `aboutId`/`target`: the person or door the message asks about. */
  steps: z.array(z.object({ personId: str(80), action: str(120), aboutId: z.string().max(80).nullish(), target: ref.nullish() }).strict()).min(1).max(5),
}).strict();
export const minimapSchema = z.object({
  type: z.literal('minimap'),
  caption: str(120),
  refs: z.array(ref).min(1).max(24),
}).strict();

export const genBlockSchema = z.discriminatedUnion('type', [statsSchema, timelineSchema, compareSchema, chipsSchema, barsSchema, calloutSchema, stepsSchema, minimapSchema]);
export type GenBlock = z.infer<typeof genBlockSchema>;
export type GenType = GenBlock['type'];
export const GEN_TYPES: ReadonlySet<string> = new Set<GenType>(['stats', 'timeline', 'compare', 'chips', 'bars', 'callout', 'steps', 'minimap']);
export const isGenType = (t: unknown): t is GenType => typeof t === 'string' && GEN_TYPES.has(t);

const inG = (g: Graph, r: { kind: string; id: string } | null | undefined) =>
  !!r && (r.kind === 'person' ? r.id in g.people : r.kind === 'event' ? r.id in g.events : r.kind === 'place' ? r.id in g.places : false);

/** Validates one composable block (and, with a graph, that every id it names is on the map). Returns the clean block or the reason it was dropped. */
export function checkGenBlock(raw: unknown, g?: Graph): { ok: true; block: GenBlock } | { ok: false; error: string } {
  const p = genBlockSchema.safeParse(raw);
  if (!p.success) return { ok: false, error: p.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'block'}: ${i.message}`).join('; ') };
  let b = p.data;
  if (g) {
    // ids off the map: optional refs are cleared, required ones drop the row (or the block)
    const clear = <T extends { ref?: NodeRef | null }>(x: T): T => (x.ref && !inG(g, x.ref) ? { ...x, ref: null } : x);
    switch (b.type) {
      case 'timeline': b = { ...b, items: b.items.map(clear) }; break;
      case 'chips': b = { ...b, chips: b.chips.map(clear) }; break;
      case 'compare': b = { ...b, left: clear(b.left), right: clear(b.right) }; break;
      case 'steps': {
        const steps = b.steps.filter((s) => s.personId in g.people && s.personId !== g.meId)
          .map((s) => ({ ...s, aboutId: s.aboutId && s.aboutId in g.people ? s.aboutId : null, target: s.target && inG(g, s.target) ? s.target : null }));
        if (!steps.length) return { ok: false, error: 'steps: no personId is in the graph' };
        b = { ...b, steps };
        break;
      }
      case 'minimap': {
        const refs = b.refs.filter((r) => inG(g, r));
        if (!refs.length) return { ok: false, error: 'minimap: no ref is in the graph' };
        b = { ...b, refs };
        break;
      }
    }
  }
  return { ok: true, block: b };
}

/** Every answer passes through here before it is sent: composable blocks are validated, the rest pass unchanged. */
export function sanitizeBlocks<T>(answer: T, g?: Graph): T {
  const a = answer as { blocks?: unknown } | null;
  if (!a || !Array.isArray(a.blocks)) return answer;
  const blocks = (a.blocks as { type?: unknown }[]).flatMap((b) => {
    if (!b || typeof b !== 'object' || !isGenType(b.type)) return [b];
    const c = checkGenBlock(b, g);
    return c.ok ? [c.block] : [];
  });
  return { ...a, blocks } as T;
}

// ---------------------------------------------------------------- deterministic helpers for the code fast paths

/** Door answers: known / one hop / outside counts, shown as a slim strip on the door card. */
export function doorStats(door: Pick<DoorResponse, 'known' | 'oneHop' | 'outside'>): Block | null {
  // zero tiers are left out; with only one tier left the strip would just repeat the card, so none
  const items = [
    { label: 'You know', value: door.known.length, caption: 'a tie here' },
    { label: 'One hop', value: door.oneHop.length, caption: 'a friend can introduce' },
    { label: 'Outside', value: door.outside.length, caption: 'public role here' },
  ].filter((i) => i.value > 0);
  return items.length >= 2 ? { type: 'stats', title: null, items } : null;
}

/** StreetPass list answers: how many passes were hung out / talked / brief (none for a single pass or a follow-up draft). */
export function passStats(blocks: Block[]): Block | null {
  const pb = blocks.find((b) => b.type === 'passes');
  if (!pb || pb.type !== 'passes' || pb.followUp || pb.passes.length < 2) return null;
  const n = (s: string) => pb.passes.filter((p) => p.strength === s).length;
  return { type: 'stats', title: null, items: [{ label: 'Hung out', value: n('hung out') }, { label: 'Talked', value: n('talked') }, { label: 'Brief', value: n('brief') }] };
}

/** "Built the most with": the projects and events you share with your top teammates, by date. */
export function sharedTimeline(g: Graph, personIds: string[]): Block | null {
  const items: Extract<Block, { type: 'timeline' }>['items'] = [];
  const seen = new Set<string>();
  // a project's date is the date of the event it was submitted to (my "Submitted "X" to ..." edge)
  const submitted = new Map<string, string>();
  for (const e of g.edges) {
    if (e.src.id !== g.meId || e.dst.kind !== 'event' || e.kind !== 'attended') continue;
    const t = /^Submitted "(.+?)" to /.exec(e.evidence)?.[1];
    if (t) submitted.set(t.toLowerCase(), e.dst.id);
  }
  for (const id of personIds.slice(0, 3)) {
    const p = g.people[id];
    if (!p) continue;
    const h = sharedHistory(g, g.meId, id);
    const first = p.name.split(' ')[0];
    for (const pr of h.projects) {
      const key = `p:${pr.title.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ev = g.events[submitted.get(pr.title.toLowerCase()) ?? ''];
      items.push({ date: ev?.startsAt ?? null, title: `Built "${pr.title}"`, subtitle: `with ${first}${ev ? ` at ${ev.name}` : ''}`, url: /^https?:/.test(pr.sourceUrl) ? pr.sourceUrl : null, ref: ev ? { kind: 'event', id: ev.id } : null });
    }
    for (const ev of h.events) {
      const key = `e:${ev.eventId}`;
      if (seen.has(key) || items.some((i) => i.ref?.id === ev.eventId)) continue;
      seen.add(key);
      items.push({ date: ev.startsAt, title: ev.name, subtitle: `with ${first}${ev.placeName ? ` · ${ev.placeName}` : ''}`, url: null, ref: { kind: 'event', id: ev.eventId } });
    }
  }
  if (!items.length) return null;
  items.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  return { type: 'timeline', title: 'Your shared history', items: items.slice(0, 6) };
}

/** Team-up answers: tappable follow-ups (intro to each host, then what the event looks like), none repeating the follow-up buttons. */
export function teamUpChips(g: Graph, ev: { id: string; name: string }, blocks: Block[], followUps: string[]): Block | null {
  const chips: Extract<Block, { type: 'chips' }>['chips'] = [];
  const hosts = blocks.find((b) => b.type === 'people' && b.title === 'Hosts');
  if (hosts?.type === 'people') for (const p of hosts.people.slice(0, 2)) {
    const name = g.people[p.personId]?.name;
    if (name) chips.push({ label: `Intro to ${name.split(' ')[0]}`, ask: `How do I get introduced to ${name}?`, ref: { kind: 'person', id: p.personId } });
  }
  chips.push(
    { label: 'Who else is there', ask: `Who is at ${ev.name}?`, ref: null },
    { label: 'Public posts', ask: `What are people posting from ${ev.name}?`, ref: null },
    { label: 'Built the most with', ask: 'Who have I built the most with?', ref: null },
  );
  const fu = new Set(followUps.map((f) => f.toLowerCase()));
  const left = chips.filter((c) => !fu.has(c.ask.toLowerCase())).slice(0, 5);
  return left.length ? { type: 'chips', title: 'Ask next', chips: left } : null;
}

/** "How do A and B connect?": A and B side by side, counted from the graph. */
export function compareTwo(g: Graph, a: string, b: string): Block | null {
  const pa = g.people[a], pb = g.people[b];
  if (!pa || !pb) return null;
  const ha = sharedHistory(g, g.meId, a), hb = sharedHistory(g, g.meId, b), ab = sharedHistory(g, a, b);
  const n = (k: number, one: string) => (k ? `${k} ${one}${k === 1 ? '' : 's'}` : 'none');
  const last = (h: typeof ha) => h.lastSeen?.name ?? 'not yet';
  const rows = [
    { label: 'Built with you', left: n(ha.projects.length, 'project'), right: n(hb.projects.length, 'project') },
    { label: 'Events with you', left: n(ha.events.length, 'event'), right: n(hb.events.length, 'event') },
    { label: 'Last seen with you', left: last(ha), right: last(hb) },
  ];
  if (ab.projects.length || ab.events.length) rows.push({ label: 'Together', left: n(ab.projects.length, 'project'), right: n(ab.events.length, 'event') });
  return { type: 'compare', title: null, left: { label: pa.name, ref: { kind: 'person', id: a } }, right: { label: pb.name, ref: { kind: 'person', id: b } }, rows };
}

/** Small ranked bars from counted rows (null below two rows: one bar is not a ranking). */
export function rankBars(title: string, rows: { label: string; value: number; caption?: string | null }[], unit: string | null = null): Block | null {
  const items = rows.filter((r) => r.label && r.value > 0).sort((x, y) => y.value - x.value).slice(0, 6).map((r) => ({ label: r.label.slice(0, 40), value: r.value, caption: r.caption ?? null }));
  return items.length >= 2 ? { type: 'bars', title, unit, items } : null;
}

/** Puts `extra` right after the first block of type `after` (or at the end), never before the lead. */
export function insertAfter(blocks: Block[], after: Block['type'], ...extra: (Block | null)[]): Block[] {
  const add = extra.filter((b): b is Block => !!b);
  if (!add.length) return blocks;
  const i = blocks.findIndex((b) => b.type === after);
  const at = i < 0 ? blocks.length : i + 1;
  return [...blocks.slice(0, at), ...add, ...blocks.slice(at)];
}

// ---------------------------------------------------------------- composeAnswer (model answers only)

export const COMPOSE_BUDGET_MS = 1400;
const MAX_GEN = 3;
const FACTS_CHARS = 3500;

/** The catalog as full JSON Schema (for tools and docs). */
export const CATALOG_JSON_SCHEMA = JSON.stringify(zodToJsonSchema(genBlockSchema, { $refStrategy: 'none' }));
/** The same catalog in compact notation for the compose prompt (fewer tokens, faster answer). `?` = optional or null; Ref = {kind:"person"|"event"|"place",id}. */
export const CATALOG_SCHEMA = [
  'stats {title?, items: 2-4 x {label<=28, value: number|string<=16, delta?<=16, caption?<=48}}',
  'timeline {title<=60, items: 1-10 x {date: "YYYY-MM-DD"|"YYYY-MM"|null, title<=80, subtitle?<=100, url?, ref?: Ref}}',
  'compare {title?, left: {label<=40, ref?: Ref}, right: {label<=40, ref?: Ref}, rows: 1-6 x {label<=28, left<=60, right<=60}}',
  'chips {title?, chips: 1-8 x {label<=36, ask: a follow-up question<=160, ref?: Ref}}',
  'bars {title<=60, unit?, items: 2-8 x {label<=40, value: number>=0, caption?<=48}}',
  `callout {icon: ${CALLOUT_ICONS.map((i) => `"${i}"`).join('|')}, title?<=48, text<=240}`,
  'steps {title<=60, steps: 1-5 x {personId, action<=120, aboutId?, target?: Ref}}  (who to message first, second, third; each row gets a draft button)',
  'minimap {caption<=120, refs: 1-24 x Ref}  (nodes to light up on the 3D map)',
].map((l) => `{"type":"${l.split(' ')[0]}", ${l.slice(l.indexOf('{') + 1)}`).join('\n');

/** Built block types a composable block can be placed after ("lead" is the opening sentence). */
const ANCHORS = ['lead', 'people', 'door', 'intro', 'path', 'event', 'schedule', 'place', 'draft', 'end'] as const;
export type Anchor = (typeof ANCHORS)[number];

export const composeSystem = () => [
  'You lay out the answer card for Rooms, an assistant over one person\'s graph of events and people built from public pages.',
  'You get the question and what the tools returned. A separate step builds the main answer from the same results: a lead sentence, then cards (people lists with a reason each, a door card for who can get you in, intro and path cards, event, schedule and place cards). Your job: add at most 2 composable blocks (3 only when each clearly earns its place) that make the card fit THIS question, and say where each goes. Good uses: numbers -> stats, a ranking -> bars, dated history -> timeline, two people or events side by side -> compare, who to message first/second/third -> steps, the one key insight -> callout, natural next questions -> chips, a set of nodes worth seeing on the map -> minimap. Add nothing when nothing clearly helps: {"layout":[]}.',
  'Rules: use ONLY facts and ids that appear in the tool results; never invent numbers, names, dates or ids. Do not restate what a people list or the lead would already say. Fewer, better blocks beat more. Keep text short.',
  `Layout: a list where {"after":"<anchor>"} places the blocks that follow it after that card (anchors: ${ANCHORS.map((a) => `"${a}"`).join(', ')}; default "lead"). Return JSON only, no prose, e.g. {"layout":[{"after":"lead"},{"type":"stats",...},{"after":"people"},{"type":"chips",...}]}`,
  `Composable blocks (strict: exactly these keys, no others; <=N is a max length in characters; Ref = {"kind":"person"|"event"|"place","id"}):\n${CATALOG_SCHEMA}`,
].join('\n\n');

export type ComposeCall = (messages: { role: 'system' | 'user' | 'assistant'; content: string }[], signal: AbortSignal) => Promise<string>;
export interface Placed { after: Anchor; block: GenBlock }
export interface LayoutResult { placed: Placed[]; composed: boolean; repaired: boolean; ms: number; reason?: string; attempts: { ms: number; errors: string[] }[] }
export interface ComposeResult extends Omit<LayoutResult, 'placed'> { answer: Answer }

function parseJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  return JSON.parse(s >= 0 && e > s ? t.slice(s, e + 1) : t);
}

/** Reads a layout: each composable block is validated (invalid ones are dropped and reported) and anchored to the nearest {"after"} before it. */
export function readLayout(raw: unknown, g?: Graph): { placed: Placed[]; errors: string[] } {
  const errors: string[] = [];
  const layout = (raw as { layout?: unknown } | null)?.layout;
  if (!Array.isArray(layout)) return { placed: [], errors: ['top level: expected {"layout":[...]}'] };
  const placed: Placed[] = [];
  let after: Anchor = 'lead';
  layout.forEach((item, i) => {
    const a = (item as { after?: unknown } | null)?.after;
    if (a !== undefined) {
      if ((ANCHORS as readonly unknown[]).includes(a)) after = a as Anchor;
      else errors.push(`layout.${i}: unknown anchor ${JSON.stringify(a)}`);
      return;
    }
    if (placed.length >= MAX_GEN) { errors.push(`layout.${i}: more than ${MAX_GEN} composable blocks`); return; }
    const c = checkGenBlock(item, g);
    if (c.ok) placed.push({ after, block: c.block }); else errors.push(`layout.${i}: ${c.error}`);
  });
  return { placed, errors };
}

/** Places composable blocks into a built answer. The built blocks keep their order (the lead stays first); a block whose anchor is missing goes at the end. */
export function placeBlocks(built: Block[], placed: Placed[]): Block[] {
  const lead = built[0]?.type === 'text' ? 0 : -1;
  const slots = new Map<number, Block[]>(); // index of the built block each goes after (-1: before everything)
  for (const p of placed) {
    let at: number;
    if (p.after === 'lead') at = lead;
    else if (p.after === 'end') at = built.length - 1;
    else { const i = built.findIndex((b, k) => b.type === p.after && k !== lead); at = i < 0 ? built.length - 1 : i; }
    slots.set(at, [...(slots.get(at) ?? []), p.block as Block]);
  }
  const out: Block[] = [...(slots.get(-1) ?? [])];
  built.forEach((b, i) => out.push(b, ...(slots.get(i) ?? [])));
  return out;
}

/**
 * MODEL answers only: asks the model for composable blocks over the catalog, validates them, repairs
 * once, and returns nothing on failure (the card keeps its built layout). Needs only the question and
 * the tool results, so it can start while the main model is still writing its answer.
 */
export async function composeLayout(o: { question: string; toolLog: { tool: string; out: string }[]; g?: Graph; call: ComposeCall; budgetMs?: number; signal?: AbortSignal }): Promise<LayoutResult> {
  const t0 = Date.now();
  const attempts: LayoutResult['attempts'] = [];
  let repaired = false;
  const done = (placed: Placed[], composed: boolean, reason?: string): LayoutResult => ({ placed, composed, repaired, ms: Date.now() - t0, attempts, ...(reason ? { reason } : {}) });
  const signal = AbortSignal.any([AbortSignal.timeout(o.budgetMs ?? 15_000), ...(o.signal ? [o.signal] : [])]);
  const facts = o.toolLog.map((t) => `${t.tool}: ${t.out.slice(0, 1200)}`).join('\n').slice(0, FACTS_CHARS);
  const messages: { role: 'system' | 'user' | 'assistant'; content: string }[] = [
    { role: 'system', content: composeSystem() },
    { role: 'user', content: `Question: ${o.question}\n\nTool results:\n${facts || '(none)'}\n\nReturn the layout JSON.` },
  ];
  for (let attempt = 0; attempt < 2; attempt++) {
    let text: string;
    const ta = Date.now();
    try { text = await o.call(messages, signal); } catch (e) { return done([], false, signal.aborted ? 'timeout' : `call failed: ${String(e).slice(0, 80)}`); }
    let r: { placed: Placed[]; errors: string[] };
    try { r = readLayout(parseJson(text), o.g); } catch { r = { placed: [], errors: ['not valid JSON'] }; }
    attempts.push({ ms: Date.now() - ta, errors: r.errors });
    if (!r.errors.length) return done(r.placed, true);
    if (attempt === 1) return done([], false, `invalid after repair: ${r.errors[0]}`);
    repaired = true;
    messages.push({ role: 'assistant', content: text.slice(0, 4000) }, { role: 'user', content: `That layout was invalid: ${r.errors.slice(0, 5).join(' | ')}. Return corrected JSON only.` });
  }
  return done([], false, 'unreachable');
}

/** Waits for a composed layout at most `waitMs` past now; on time, places it into the built answer, otherwise keeps the built layout. */
export async function composeAnswer(built: Answer, pending: Promise<LayoutResult>, waitMs = COMPOSE_BUDGET_MS): Promise<ComposeResult> {
  const t0 = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), waitMs); });
  const r = await Promise.race([pending.catch(() => null), late]);
  clearTimeout(timer);
  const waited = Date.now() - t0;
  if (!r) return { answer: built, composed: false, repaired: false, ms: waited, attempts: [], reason: 'over budget' };
  const { placed, ...rest } = r;
  return { ...rest, ms: waited, answer: r.composed && placed.length ? { ...built, blocks: placeBlocks(built.blocks, placed) } : built };
}
