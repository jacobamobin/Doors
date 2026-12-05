/**
 * The one client module that talks to the data API. With `?fixture=1` in the URL every call is
 * served by the scripted fixture in `dev/fixture.ts`, so the whole app runs without a backend.
 */
import type { AgentEvent, Graph } from '@rooms/core';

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
export interface StreamHandlers {
  agent(e: AgentEvent): void;
  item(i: ItemMsg): void;
}

export interface RoomsApi {
  createSession(input: { name: string; lat: number; lng: number; acceptedTerms: boolean }): Promise<{ sessionId: string }>;
  candidates(sessionId: string): Promise<{ status: 'pending' | 'ready'; candidates: Candidate[] }>;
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
    let last = after;
    let es: EventSource | null = null;
    let closed = false;
    let retry = 500;
    const open = () => {
      if (closed) return;
      es = new EventSource(`/api/sessions/${id}/stream?after=${last}`);
      es.addEventListener('agent', (m) => {
        const e = JSON.parse((m as MessageEvent).data) as AgentEvent;
        last = Math.max(last, e.seq);
        retry = 500;
        h.agent(e);
      });
      es.addEventListener('item', (m) => {
        const i = JSON.parse((m as MessageEvent).data) as ItemMsg;
        last = Math.max(last, i.seq);
        retry = 500;
        h.item(i);
      });
      es.onerror = () => {
        es?.close();
        if (!closed) setTimeout(open, (retry = Math.min(retry * 2, 8000)));
      };
    };
    open();
    return () => {
      closed = true;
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
