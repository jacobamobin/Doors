/**
 * The one client module that talks to the data API. With `?fixture=1` in the URL every call is
 * served by the scripted fixture in `dev/fixture.ts`, so the whole app runs without a backend.
 */
import type { AgentEvent, DraftAsk, Graph, NodeRef } from '@rooms/core';
import type { ChatAnswer, ChatHandlers, DoorResponse, Step } from '@/catalog/blocks';
import type { Channel, Draft } from '@/catalog/draft';

export interface Candidate {
  id: string;
  name: string;
  photoUrl: string | null;
  headline: string | null;
  devpost: string | null;
  github: string | null;
  sources: string[];
  empty?: true;
}
export interface Stats {
  sessions: number;
  agentsRunning: number;
  pagesRead: number;
}
export interface ItemMsg {
  seq: number;
  kind: string;
  nodeId: string;
}
export interface BuildTotals {
  pagesRead: number;
  sourcesSearched: number;
  peopleFound: number;
  eventsFound: number;
  linksFound: number;
}
export interface BuildStatus extends Partial<BuildTotals> {
  status: string;
  pending: number;
  running: number;
  done: number;
  dead: number;
  /** the session's depth 0-1 jobs are done (plus a short quiet): the ready beat */
  ready?: boolean;
  /** everything drained */
  settled?: boolean;
}
export interface StreamHandlers {
  agent(e: AgentEvent): void;
  item(i: ItemMsg): void;
  /** the build queue for this session; done when pending + running is 0 */
  status?(s: BuildStatus): void;
  /** the candidate search finished (sent once, while the session is choosing) */
  candidates?(c: { status: 'ready' | 'pending'; candidates: Candidate[]; stillLooking?: boolean }): void;
  /** the whole graph, sent once when `ready` first flips true */
  graph?(g: Graph): void;
}

export interface RoomsApi {
  createSession(input: { name: string; lat?: number; lng?: number; acceptedTerms: boolean }): Promise<{ sessionId: string }>;
  /** location on ({lat, lng}) or off (coordinates and here-now forgotten for this session) */
  setLocation?(id: string, loc: { lat: number; lng: number } | null): Promise<void>;
  candidates(sessionId: string): Promise<{ status: 'pending' | 'ready'; candidates: Candidate[]; stillLooking?: boolean }>;
  pick(sessionId: string, candidateId: string): Promise<void>;
  graph(sessionId: string): Promise<Graph>;
  stream(sessionId: string, after: number, h: StreamHandlers): () => void;
  stats(): Promise<Stats>;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.url} → ${res.status}`);
  return res.json() as Promise<T>;
}

const live: RoomsApi = {
  async createSession(input) {
    return json(await fetch('/api/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }));
  },
  async setLocation(id, loc) {
    await json(await fetch(`/api/sessions/${id}/location`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(loc ?? { off: true }) }));
  },
  async candidates(id) {
    return json(await fetch(`/api/sessions/${id}/candidates`));
  },
  async pick(id, candidateId) {
    await json(await fetch(`/api/sessions/${id}/pick`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ candidateId }) }));
  },
  async graph(id) {
    return json(await fetch(`/api/sessions/${id}/graph`));
  },
  stream(id, after, h) {
    // agent events and graph items have separate sequences; resume each from where it stopped
    let lastAgent = after;
    let lastItem = 0;
    let es: EventSource | null = null;
    let closed = false;
    let retry = 500;
    let rotate: ReturnType<typeof setTimeout> | null = null;
    const open = () => {
      if (closed) return;
      // the host cuts a response at its 300 s limit, which the browser reports as a protocol error;
      // hand over to a fresh connection (resuming from the last seq) well before that
      if (rotate) clearTimeout(rotate);
      rotate = setTimeout(() => { es?.close(); open(); }, 240_000);
      es = new EventSource(`/api/sessions/${id}/stream?after=${lastAgent}&afterItems=${lastItem}`);
      es.addEventListener('agent', (m) => {
        const e = JSON.parse((m as MessageEvent).data) as AgentEvent;
        if (e.seq <= lastAgent) return;
        lastAgent = e.seq;
        retry = 500;
        h.agent(e);
      });
      es.addEventListener('item', (m) => {
        const i = JSON.parse((m as MessageEvent).data) as ItemMsg;
        if (i.seq <= lastItem) return;
        lastItem = i.seq;
        retry = 500;
        h.item(i);
      });
      es.addEventListener('graph', (m) => h.graph?.(JSON.parse((m as MessageEvent).data) as Graph));
      es.addEventListener('candidates', (m) => h.candidates?.(JSON.parse((m as MessageEvent).data)));
      es.addEventListener('status', (m) => h.status?.(JSON.parse((m as MessageEvent).data) as BuildStatus));
      es.onerror = () => {
        es?.close();
        if (rotate) clearTimeout(rotate);
        if (!closed) setTimeout(open, (retry = Math.min(retry * 2, 8000)));
      };
    };
    open();
    return () => {
      closed = true;
      if (rotate) clearTimeout(rotate);
      es?.close();
    };
  },
  async stats() {
    return json(await fetch('/api/stats'));
  },
};

let chosen: RoomsApi | null = null;

/** `?demo=1`: recording mode. Hides dev controls and anything unfinished. */
export function isDemo(): boolean {
  return typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('demo');
}

export function isFixture(): boolean {
  return typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('fixture');
}

export async function api(): Promise<RoomsApi> {
  if (chosen) return chosen;
  chosen = isFixture() ? (await import('@/dev/fixture')).fixtureApi : live;
  return chosen;
}

/* ---------- live-only calls (the fixture answers these in the browser) ---------- */

const post = (url: string, body: unknown, signal?: AbortSignal) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });

/** POST /api/chat → SSE `step`… `answer` `done`. Returns a cancel function. */
/** `context`: the last answer's people, events and places; `view`: what is open on screen (a person page, a card); `viewFirst`: it was opened after that answer. */
export type ChatConvo = { context: unknown; view: NodeRef | null; viewFirst: boolean };
export function chatStream(sessionId: string, text: string, chips: NodeRef[], convo: ChatConvo | null, h: ChatHandlers): () => void {
  const ac = new AbortController();
  let finished = false;
  const finish = () => { if (!finished) { finished = true; h.done(); } };
  (async () => {
    const res = await post('/api/chat', { sessionId, text, chips, ...(convo ?? {}) }, ac.signal);
    if (!res.ok || !res.body) throw new Error(`/api/chat → ${res.status}`);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let event = 'message';
        let data = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data += line.slice(5).trim();
        }
        if (event === 'step' && data) h.step(JSON.parse(data) as Step);
        else if (event === 'lead' && data) h.lead?.(JSON.parse(data) as { text: string });
        else if (event === 'answer' && data) h.answer(JSON.parse(data) as ChatAnswer);
        else if (event === 'error') throw new Error(data || 'chat failed');
        else if (event === 'done') finish();
      }
    }
    finish();
  })().catch((e) => {
    if (ac.signal.aborted) return;
    finished = true;
    h.error(e);
  });
  return () => ac.abort();
}

type DraftReq = { sessionId: string; toId: string; aboutId?: string | null; target: NodeRef; mode?: 'in' | 'hired'; channel?: Channel; ask?: DraftAsk | null };
/** Drafts asked for (or prefetched) this page load, by request: a card can start one before its button is pressed. */
const drafts = new Map<string, Promise<Draft>>();
/** The growing email while the server streams it, and who is watching, by request. */
const partials = new Map<string, { last: Draft | null; subs: Set<(d: Draft) => void> }>();
const draftKey = (body: DraftReq) => JSON.stringify([body.sessionId, body.toId, body.aboutId ?? null, body.target.kind, body.target.id, body.mode ?? null, body.channel ?? null, body.ask ?? null]);

/** POST /api/draft as a stream: `partial` frames (email only) then one `draft` frame. */
async function streamDraft(key: string, body: DraftReq): Promise<Draft> {
  const res = await fetch('/api/draft', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`/api/draft → ${res.status}`);
  if (!(res.headers.get('content-type') ?? '').includes('event-stream') || !res.body) return res.json() as Promise<Draft>;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = frame.match(/^event: (.*)$/m)?.[1];
      const data = frame.match(/^data: (.*)$/m)?.[1];
      if (!data) continue;
      if (event === 'partial') { const p = partials.get(key) ?? { last: null, subs: new Set() }; p.last = JSON.parse(data) as Draft; partials.set(key, p); p.subs.forEach((f) => f(p.last!)); }
      else if (event === 'draft') return JSON.parse(data) as Draft;
      else if (event === 'error') throw new Error('draft failed');
    }
  }
  throw new Error('draft stream ended early');
}

export function fetchDraft(body: DraftReq): Promise<Draft> {
  const key = draftKey(body);
  let p = drafts.get(key);
  if (!p) {
    p = streamDraft(key, body);
    drafts.set(key, p);
    p.catch(() => drafts.delete(key)).finally(() => partials.delete(key));
  }
  return p;
}
/** Follows the email text while it streams (calls back at once with what has arrived so far). Returns an unsubscribe. */
export function watchDraft(body: DraftReq, f: (d: Draft) => void): () => void {
  const key = draftKey(body);
  const p = partials.get(key) ?? { last: null, subs: new Set<(d: Draft) => void>() };
  partials.set(key, p);
  p.subs.add(f);
  if (p.last) f(p.last);
  return () => { p.subs.delete(f); };
}
/** Starts a draft early so opening it later is instant (failures are forgotten and retried on open). */
export function prefetchDraft(body: DraftReq): void {
  if (isFixture()) return;
  fetchDraft(body).catch(() => {});
}

/** Asks the server about a door; for a place this also queues research into who runs it. */
export async function fetchDoor(sessionId: string, target: NodeRef): Promise<DoorResponse> {
  return json(await post('/api/door', { sessionId, target }));
}


/** Perform a `confirm` block the user accepted. */
export async function confirmAction(sessionId: string, action: string, payload: Record<string, unknown>): Promise<{ ok: boolean; error?: string; pages?: { url: string; title: string }[] }> {
  const res = await post('/api/chat/confirm', { sessionId, action, payload });
  return res.json();
}
