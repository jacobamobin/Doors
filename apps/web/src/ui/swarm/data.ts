'use client';
/**
 * The agents behind a session, real data only.
 *
 * Contract (served by the core side): GET /api/sessions/:id/swarm ->
 *   { agents: { id, kind, label, source, status, startedAt, finishedAt, ms, found: {people,events,projects,links}, parentId? }[],
 *     totals: { agents, running, done, failed, people, events, projects, sources }, settled }
 * Polled every 400 ms while anything runs, every 3 s otherwise. Until that endpoint answers, the same
 * shape is derived from the session's own stream (one agent per page read, found counts from the
 * graph edges that cite that page). Nothing is ever invented: a missing number is left out.
 */
import { useEffect, useMemo, useState } from 'react';
import type { AgentEvent, Graph } from '@rooms/core';
import { useRooms } from '@/state/store';
import { isFixture } from '@/state/api';
import { cleanMsg } from '../format';

export type SwarmStatus = 'queued' | 'running' | 'done' | 'failed' | 'cached';
export interface SwarmAgent {
  id: string;
  kind: string;
  label: string;
  source: string;
  status: SwarmStatus;
  ms: number | null;
  found: { people: number; events: number } | null;
  /** what the job read (a url, slug or handle), to match a server row to the stream's row for the same page */
  key?: string;
}
export interface Swarm {
  agents: SwarmAgent[];
  totals: { agents: number; running: number; done: number; failed: number; people: number | null; events: number | null; sources: number };
  settled: boolean;
  from: 'server' | 'stream';
}

/** the queue's own words for a result it already had */
const CACHED = /\((?:cached|already researched)[^)]*\)/i;
const STATUSES: SwarmStatus[] = ['queued', 'running', 'done', 'failed', 'cached'];
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A source's short name, for clustering: devpost, luma, github, or the site's host. */
export function sourceOf(url: string | null, agent = ''): string {
  let host = '';
  try { host = url ? new URL(url).hostname.replace(/^www\./, '') : ''; } catch { /* not a url */ }
  const s = `${host} ${agent}`.toLowerCase();
  if (/devpost/.test(s)) return 'Devpost';
  if (/lu\.?ma|luma/.test(s)) return 'Luma';
  if (/github/.test(s)) return 'GitHub';
  if (/linkedin/.test(s)) return 'LinkedIn';
  if (/eventbrite/.test(s)) return 'Eventbrite';
  return host ? host.split('.').slice(-2, -1)[0].replace(/^\w/, (c) => c.toUpperCase()) : 'Web';
}

/** "Reading Luma: lu.ma/abc" -> "lu.ma/abc"; "Reading project: my-app" -> "my-app" */
const keyOf = (label: string) => label.replace(/^[^:]*:\s*/, '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '');

/**
 * The stream says nothing about whether a page was read now or recalled from an earlier session; the
 * server's job table does. Its recalled rows mark the stream's rows for the same page.
 */
export function markRecalled(stream: Swarm, server: Swarm): Swarm {
  const keys = server.agents.filter((a) => a.status === 'cached' && a.key && a.key.length >= 3).map((a) => a.key!);
  if (!keys.length) return stream;
  const agents = stream.agents.map((a) => {
    if (a.status !== 'done') return a;
    const id = a.id.toLowerCase().replace(/^https?:\/\/(www\.)?/, '');
    // the key must be a whole host label or path segment ("jacob" must not mark "jacobamobin")
    const at = (k: string) => { const i = id.indexOf(k); return i >= 0 && (i === 0 || /[/.@]/.test(id[i - 1])) && (i + k.length === id.length || /[/.?#]/.test(id[i + k.length])); };
    return keys.some(at) ? { ...a, status: 'cached' as const, ms: null } : a;
  });
  return { ...stream, agents };
}

function normalize(raw: unknown): Swarm | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.agents)) return null;
  const agents: SwarmAgent[] = r.agents.flatMap((a, i) => {
    if (!a || typeof a !== 'object') return [];
    const o = a as Record<string, unknown>;
    const f = o.found && typeof o.found === 'object' ? (o.found as Record<string, unknown>) : null;
    const status = STATUSES.includes(o.status as SwarmStatus) ? (o.status as SwarmStatus) : 'queued';
    return [{
      id: String(o.id ?? i),
      kind: typeof o.kind === 'string' ? o.kind : '',
      label: typeof o.label === 'string' ? o.label : typeof o.kind === 'string' ? o.kind : 'Agent',
      source: typeof o.source === 'string' && o.source ? sourceOf(/^https?:/.test(o.source) ? o.source : null, o.source) : 'Web',
      status,
      // a recalled result has no duration of its own in this session
      ms: status === 'cached' ? null : num(o.ms),
      ...(typeof o.label === 'string' ? { key: keyOf(o.label) } : {}),
      found: f ? { people: num(f.people) ?? 0, events: num(f.events) ?? 0 } : null,
    }];
  });
  const t = (r.totals && typeof r.totals === 'object' ? r.totals : {}) as Record<string, unknown>;
  const count = (s: SwarmStatus) => agents.filter((a) => a.status === s).length;
  return {
    agents,
    totals: {
      agents: num(t.agents) ?? agents.length,
      running: num(t.running) ?? count('running'),
      done: num(t.done) ?? count('done') + count('cached'),
      failed: num(t.failed) ?? count('failed'),
      people: num(t.people),
      events: num(t.events),
      sources: num(t.sources) ?? new Set(agents.map((a) => a.source)).size,
    },
    settled: r.settled === true,
    from: 'server',
  };
}

/** The coarser view from the stream: one agent per page read, found from the edges citing it. */
export function fromStream(evs: AgentEvent[], g: Graph | null, settled: boolean): Swarm {
  const by = new Map<string, { first: AgentEvent; last: AgentEvent }>();
  for (const e of evs) {
    const k = e.url ?? `${e.agent}#${e.seq}`;
    const have = by.get(k);
    if (have) have.last = e; else by.set(k, { first: e, last: e });
  }
  const found = new Map<string, { people: Set<string>; events: Set<string> }>();
  if (g) for (const ed of g.edges) {
    if (!by.has(ed.sourceUrl)) continue;
    const f = found.get(ed.sourceUrl) ?? found.set(ed.sourceUrl, { people: new Set(), events: new Set() }).get(ed.sourceUrl)!;
    for (const n of [ed.src, ed.dst]) if (n.id !== g.meId) (n.kind === 'event' ? f.events : n.kind === 'person' ? f.people : null)?.add(n.id);
  }
  const agents: SwarmAgent[] = [...by].map(([k, { first, last }]) => {
    const f = found.get(k);
    const ms = last !== first ? Date.parse(last.at) - Date.parse(first.at) : NaN;
    return {
      id: k,
      kind: first.agent,
      label: cleanMsg(last.status === 'running' ? first.message : last.message) || first.agent,
      source: sourceOf(first.url, first.agent),
      status: last.status === 'running' ? 'running' : last.status === 'failed' ? 'failed' : CACHED.test(last.message) ? 'cached' : 'done',
      // a recalled result has no duration of its own
      ms: !CACHED.test(last.message) && Number.isFinite(ms) && ms >= 0 ? ms : null,
      found: f ? { people: f.people.size, events: f.events.size } : null,
    };
  });
  const totals = useRooms.getState().totals;
  return {
    agents,
    totals: {
      agents: agents.length,
      running: agents.filter((a) => a.status === 'running').length,
      done: agents.filter((a) => a.status === 'done' || a.status === 'cached').length,
      failed: agents.filter((a) => a.status === 'failed').length,
      people: totals?.peopleFound ?? (g ? Object.keys(g.people).length - 1 : null),
      events: totals?.eventsFound ?? (g ? Object.keys(g.events).length : null),
      sources: new Set(agents.map((a) => a.source)).size,
    },
    settled,
    from: 'stream',
  };
}

/** The live swarm for this session (null before a session exists). */
export function useSwarm(): Swarm | null {
  const sessionId = useRooms((s) => s.sessionId);
  const phase = useRooms((s) => s.phase);
  const evs = useRooms((s) => s.agentEvents);
  const graph = useRooms((s) => s.graph);
  const [server, setServer] = useState<Swarm | null>(null);
  const [missing, setMissing] = useState(false);
  const live = phase === 'building' || phase === 'ready';
  useEffect(() => {
    if (!sessionId || !live || missing || isFixture()) return;
    let stop = false;
    let t: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/swarm`);
        if (res.status === 404) { if (!stop) setMissing(true); return; }
        const s = res.ok ? normalize(await res.json()) : null;
        if (stop) return;
        if (s) setServer(s);
        const busy = !s || !s.settled || s.totals.running > 0 || useRooms.getState().phase === 'building';
        t = setTimeout(tick, busy ? 400 : 3000);
      } catch {
        if (!stop) t = setTimeout(tick, 2000);
      }
    };
    void tick();
    return () => { stop = true; if (t) clearTimeout(t); };
  }, [sessionId, live, missing]);
  const derived = useMemo(() => (live ? fromStream(evs, graph, phase === 'ready') : null), [evs, graph, phase, live]);
  if (!live) return null;
  // both are real. The server's job table is the truth (it knows what was recalled from an earlier
  // session); the stream also carries notes that are not jobs, and the job table can lag it early on,
  // so the stream is shown only while the table is clearly behind, with the table's recalled rows marked.
  if (server && derived && server.agents.length < derived.agents.length * 0.8) return markRecalled(derived, server);
  return server ?? derived;
}
