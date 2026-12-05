/**
 * The live fleet: up to 128 tool-using agents in parallel lanes (64 per TELUS GPU), each working a goal
 * through tool calls (search, fetch, read, save a finding), handing leads to each other through a shared
 * frontier. Built only from the session's agent events; the width and the GPU split come from the data.
 *
 * Every field is optional and read defensively (the per-event shape is additive):
 *   { seq, at, agent, status, message, url,
 *     slot (1-based), gpu?, goal?, role?, tool?, query?, url?, ms?, tokens? (number | {in,out}),
 *     tokensIn?, tokensOut?, callId?, final?, recalled?, fromSlot? | lead: { fromSlot },
 *     finding?: { claim, quote, source, verified?, newPerson? } }
 * Pure: no React, no store, so it is tested on its own.
 */

export type Tool = 'search' | 'fetch' | 'read' | 'save' | 'verify' | 'think' | 'other';
export type FleetState = Tool | 'idle' | 'done' | 'failed' | 'recalled';

export interface Finding { claim: string; quote: string | null; source: string | null; host: string | null; verified: boolean; newPerson: boolean }
export interface FleetStep {
  seq: number;
  at: number;
  tool: Tool;
  toolName: string;
  query: string | null;
  url: string | null;
  host: string | null;
  ms: number | null;
  tokensIn: number;
  tokensOut: number;
  tokens: number;
  status: 'running' | 'done' | 'failed';
  finding: Finding | null;
  callId: string | null;
}
export interface FleetTask { goal: string; role: string | null; steps: FleetStep[]; recalled: boolean; fromSlot: number | null; startedAt: number; finished: boolean; failed: boolean }
export interface FleetAgent {
  slot: number;
  gpu: number;
  tasks: FleetTask[];
  cur: FleetTask | null;
  last: FleetStep | null;
  state: FleetState;
  steps: number;
  findings: number;
  verified: number;
  lastVerifiedAt: number | null;
  /** bumps whenever this lane changes (tiles re-render only then) */
  v: number;
}
export interface Handoff { at: number; from: number; to: number; lead: string }
export interface TickerItem { key: string; at: number; slot: number; tool: Tool; text: string; url: string | null; finding: Finding | null; recalled: boolean }
export interface Fleet {
  width: number;
  perGpu: number;
  gpus: number;
  agents: FleetAgent[];
  totals: { active: number; searches: number; fetches: number; tokensIn: number; tokensOut: number; tokens: number; findings: number; verified: number; newPeople: number; handoffs: number; recalled: number };
  ticker: TickerItem[];
  handoffs: Handoff[];
  endsAt: number | null;
  lastAt: number;
  /** a stand-in run (`?fleet=mock`), labelled as such on screen */
  mock?: boolean;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const time = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);
export const hostOf = (u: string | null): string | null => { try { return u ? new URL(u).hostname.replace(/^www\./, '') : null; } catch { return null; } };

export function toolOf(name: string | null): Tool {
  const n = (name ?? '').toLowerCase();
  if (!n) return 'other';
  if (/search|query|google|lookup/.test(n)) return 'search';
  if (/verif|check|confirm/.test(n)) return 'verify';
  if (/save|record|finding|store|write|emit/.test(n)) return 'save';
  if (/fetch|open|get|browse|crawl|download|visit/.test(n)) return 'fetch';
  if (/read|extract|parse|scan/.test(n)) return 'read';
  if (/think|plan|reason|decide/.test(n)) return 'think';
  return 'other';
}

function tokensOf(o: Record<string, unknown>): { tin: number; tout: number; total: number } {
  const t = obj(o.tokens);
  const tin = num(o.tokensIn) ?? num(t?.in) ?? num(t?.input) ?? num(t?.prompt) ?? 0;
  const tout = num(o.tokensOut) ?? num(t?.out) ?? num(t?.output) ?? num(t?.completion) ?? 0;
  const total = num(o.tokens) ?? num(t?.total) ?? tin + tout;
  return { tin, tout, total: Math.max(total, tin + tout) };
}

function findingOf(o: Record<string, unknown>): Finding | null {
  const f = obj(o.finding);
  if (!f) return null;
  const claim = str(f.claim) ?? str(f.text) ?? str(f.summary);
  if (!claim) return null;
  const source = str(f.source) ?? str(f.url) ?? str(f.sourceUrl);
  return { claim, quote: str(f.quote), source, host: hostOf(source), verified: f.verified === true || o.verified === true, newPerson: f.newPerson === true || f.isNew === true };
}

/** What the tile and the ticker say a step is doing, in a few words. */
export function stepText(s: FleetStep): string {
  const where = s.host ?? (s.url ? s.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40) : null);
  switch (s.tool) {
    case 'search': return s.query ? `searching “${s.query}”` : 'searching';
    case 'fetch': return where ? `${s.status === 'running' ? 'fetching' : 'fetched'} ${where}` : 'fetching';
    case 'read': return where ? `reading ${where}` : 'reading';
    case 'save': return s.finding ? (s.finding.verified ? 'saved a verified finding' : 'saved a finding') : 'saving finding';
    case 'verify': return s.finding?.verified ? 'verified a finding' : 'checking a finding';
    case 'think': return 'planning next step';
    default: return s.toolName || 'working';
  }
}

/** The same step in as few words as fit a tile (the icon says which tool). */
export function stepShort(s: FleetStep): string {
  const where = s.host ?? (s.url ? s.url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0] : null);
  switch (s.tool) {
    case 'search': return s.query ? `“${s.query}”` : 'searching';
    case 'fetch': return where ?? 'fetching';
    case 'read': return where ? `reading ${where}` : 'reading';
    case 'save': return s.finding ? (s.finding.verified ? 'saved verified finding' : 'saved finding') : 'saving finding';
    case 'verify': return s.finding?.verified ? 'verified' : 'checking';
    default: return stepText(s);
  }
}

const TERMINAL = /^(done|finish|finished|complete|stop|end)$/i;

export interface FleetBuilder {
  /** Read events `evs[from..]` (the stream only appends, so each event is read once). */
  add(evs: readonly unknown[], from?: number, to?: number): void;
  /** How many events it has read. */
  readonly read: number;
  /** The fleet now, or null when no event carried a lane. Agents keep their identity; `v` bumps on change. */
  snapshot(opts?: { width?: number | null; endsAt?: number | null; perGpu?: number | null }): Fleet | null;
}

/** Builds the fleet event by event, so a long run is not re-read on every update. */
export function createFleetBuilder(): FleetBuilder {
  const bySlot = new Map<number, FleetAgent>();
  const gpuOf = new Map<number, number>();
  const idle = new Map<number, FleetAgent>();
  const calls = new Map<string, FleetStep>();
  const handoffs: Handoff[] = [];
  const recent: TickerItem[] = [];
  let gpuSeen = 0;
  let lastAt = 0;
  let read = 0;
  let version = 0;
  let cache: { key: string; f: Fleet | null } | null = null;
  const totals = { active: 0, searches: 0, fetches: 0, tokensIn: 0, tokensOut: 0, tokens: 0, findings: 0, verified: 0, newPeople: 0, handoffs: 0, recalled: 0 };
  const one = (raw: unknown) => {
    const o = obj(raw);
    if (!o) return;
    const slot = num(o.slot);
    if (slot == null || slot < 1 || slot > 4096) return;
    version++;
    const at = time(o.at) ?? lastAt;
    lastAt = Math.max(lastAt, at);
    const gpu = num(o.gpu);
    if (gpu != null) { gpuSeen = Math.max(gpuSeen, gpu); gpuOf.set(slot, gpu); }
    let ag = bySlot.get(slot);
    if (!ag) { ag = { slot, gpu: gpu ?? 0, tasks: [], cur: null, last: null, state: 'idle', steps: 0, findings: 0, verified: 0, lastVerifiedAt: null, v: 0 }; bySlot.set(slot, ag); idle.delete(slot); }
    ag.v++;
    const goal = str(o.goal);
    const recalled = o.recalled === true || o.readNow === false || o.fromStore === true;
    const lead = obj(o.lead);
    const fromSlot = num(o.fromSlot) ?? num(o.leadFromSlot) ?? num(lead?.fromSlot) ?? num(lead?.from);
    // a new goal (or the first event in a lane) starts a task
    if (!ag.cur || (goal && goal !== ag.cur.goal) || (ag.cur.finished && goal)) {
      const t: FleetTask = { goal: goal ?? str(o.message) ?? 'Working', role: str(o.role), steps: [], recalled, fromSlot: fromSlot != null && fromSlot !== slot ? fromSlot : null, startedAt: at, finished: false, failed: false };
      ag.tasks.push(t);
      ag.cur = t;
      if (t.fromSlot != null) { handoffs.push({ at, from: t.fromSlot, to: slot, lead: t.goal }); totals.handoffs++; }
      if (recalled) totals.recalled++;
    }
    const task = ag.cur!;
    if (recalled) task.recalled = true;
    if (!task.role) task.role = str(o.role);
    const toolName = str(o.tool) ?? '';
    const status = o.status === 'failed' ? 'failed' : o.status === 'running' ? 'running' : 'done';
    if (o.final === true || TERMINAL.test(toolName)) {
      task.finished = true;
      task.failed = status === 'failed';
      ag.state = recalled || task.recalled ? 'recalled' : task.failed ? 'failed' : 'done';
      return;
    }
    if (!toolName && !findingOf(o)) {
      // a lane note without a tool call: a status line, or the end of the task
      if (status === 'failed') { task.finished = true; task.failed = true; ag.state = 'failed'; }
      else if (recalled) ag.state = 'recalled';
      return;
    }
    const url = str(o.url);
    const callId = str(o.callId) ?? str(o.stepId);
    const key = callId ? `${slot}:${callId}` : null;
    const tok = tokensOf(o);
    const finding = findingOf(o);
    let step = key ? calls.get(key) : undefined;
    if (!step) {
      // the end of a call that started without an id: the last running step with the same tool
      const prev = task.steps[task.steps.length - 1];
      if (!key && prev && prev.status === 'running' && status !== 'running' && prev.toolName === (toolName || prev.toolName)) step = prev;
    }
    const isNew = !step;
    if (!step) {
      step = { seq: num(o.seq) ?? 0, at, tool: toolName ? toolOf(toolName) : finding ? 'save' : 'other', toolName, query: str(o.query), url, host: str(o.domain) ?? hostOf(url), ms: null, tokensIn: 0, tokensOut: 0, tokens: 0, status, finding: null, callId };
      task.steps.push(step);
      if (key) calls.set(key, step);
      ag.steps++;
      if (step.tool === 'search') totals.searches++;
      if (step.tool === 'fetch') totals.fetches++;
    }
    step.status = status;
    step.query = str(o.query) ?? step.query;
    if (url) { step.url = url; step.host = str(o.domain) ?? hostOf(url) ?? step.host; }
    step.ms = recalled || task.recalled ? null : num(o.ms) ?? (status !== 'running' && !isNew ? Math.max(0, at - step.at) : step.ms);
    step.tokensIn += tok.tin; step.tokensOut += tok.tout; step.tokens += tok.total;
    totals.tokensIn += tok.tin; totals.tokensOut += tok.tout; totals.tokens += tok.total;
    if (finding && !step.finding) {
      step.finding = finding;
      ag.findings++; totals.findings++;
      if (finding.verified) { ag.verified++; totals.verified++; ag.lastVerifiedAt = at; }
      if (finding.newPerson) totals.newPeople++;
    } else if (finding && finding.verified && step.finding && !step.finding.verified) {
      step.finding = finding;
      ag.verified++; totals.verified++; ag.lastVerifiedAt = at;
    }
    ag.last = step;
    ag.state = task.recalled ? 'recalled' : status === 'failed' ? 'failed' : step.tool;
    if (isNew || finding) recent.push({ key: `${slot}:${step.seq}:${step.callId ?? ''}:${isNew ? 's' : 'f'}`, at, slot, tool: step.tool, text: stepText(step), url: step.finding?.source ?? step.url, finding: step.finding, recalled: task.recalled });
    if (recent.length > 120) recent.splice(0, recent.length - 80);
  };
  return {
    get read() { return read; },
    add(evs, from = read, to = evs.length) {
      for (let i = from; i < to; i++) one(evs[i]);
      read = Math.max(read, to);
    },
    snapshot(opts = {}) {
      if (!bySlot.size) return null;
      const key = `${version}|${opts.width ?? ''}|${opts.endsAt ?? ''}|${opts.perGpu ?? ''}`;
      if (cache?.key === key) return cache.f;
      const maxSlot = Math.max(...bySlot.keys());
      const width = Math.max(maxSlot, Math.round(opts.width ?? 0));
      const perGpu = Math.max(1, Math.round(opts.perGpu ?? (gpuSeen > 0 ? Math.ceil(width / (gpuSeen + 1)) : Math.min(64, width))));
      const agents: FleetAgent[] = [];
      let active = 0;
      for (let s = 1; s <= width; s++) {
        let a = bySlot.get(s);
        if (!a) { a = idle.get(s) ?? { slot: s, gpu: 0, tasks: [], cur: null, last: null, state: 'idle' as const, steps: 0, findings: 0, verified: 0, lastVerifiedAt: null, v: 0 }; idle.set(s, a); }
        const g = gpuOf.get(s) ?? Math.floor((s - 1) / perGpu);
        if (a.gpu !== g) { a.gpu = g; a.v++; }
        agents.push(a);
        if (a.state !== 'idle' && a.state !== 'done' && a.state !== 'failed' && a.state !== 'recalled') active++;
      }
      const gpus = Math.max(1, ...agents.map((a) => a.gpu + 1));
      const f: Fleet = { width, perGpu, gpus, agents, totals: { ...totals, active }, ticker: recent.slice(-40).reverse(), handoffs: handoffs.slice(-24), endsAt: opts.endsAt ?? null, lastAt };
      cache = { key, f };
      return f;
    },
  };
}

/**
 * The fleet from the session's events, or null when no event carries a lane (an older run: the swarm
 * stage shows its pages instead). `width` and `endsAt` come from /swarm's run when it sends them.
 */
export function fleetFromEvents(evs: readonly unknown[], opts: { width?: number | null; endsAt?: number | null; perGpu?: number | null } = {}): Fleet | null {
  const b = createFleetBuilder();
  b.add(evs);
  return b.snapshot(opts);
}
