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
import { chunkLoaded } from '@/state/chunk';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { AgentEvent, Graph } from '@rooms/core';
import { useRooms } from '@/state/store';
import { isFixture } from '@/state/api';
import { cleanMsg } from '../format';
import { hostname } from '../url';

export type SwarmStatus = 'queued' | 'running' | 'extracting' | 'done' | 'failed' | 'cached';
export interface SwarmAgent {
  id: string;
  kind: string;
  label: string;
  source: string;
  status: SwarmStatus;
  ms: number | null;
  found: { people: number; events: number; projects?: number; links?: number } | null;
  /** the page it read, its title and host, when known (from /swarm, else matched from the session's stream) */
  url?: string | null;
  title?: string | null;
  host?: string | null;
  depth?: number;
  parentId?: string | null;
  startedAt?: number | null;
  finishedAt?: number | null;
  /** the live run's lane this agent holds, its role and model, tokens spent (when the run reports them) */
  slot?: number | null;
  role?: string | null;
  model?: string | null;
  tokens?: number | null;
  /** what the job read (a url, slug or handle), to match a server row to the stream's row for the same page */
  key?: string;
  /** a GPU agent (core docs/swarm.md): its lane's goal and its tool calls so far (last 8) */
  goal?: string | null;
  steps?: { tool: string; arg: string; ms: number | null; ok: boolean; note: string | null }[];
  promptTokens?: number | null;
  completionTokens?: number | null;
  /** core's site key for the page (devpost, github, linkedin, instagram, tiktok, x, youtube, luma, personal, web) and its title without the site suffix */
  site?: string | null;
  shortTitle?: string | null;
  /** core's gpu.ring: 'own' is the viewer's own work, 'event' an agent on the people at an event they are at
   * (absent on rows from before core sent it: those count as own) */
  ring?: 'own' | 'event';
}
/** One of the picked person's own profiles with core's true status for it (core Swarm.profiles). */
export interface SwarmProfile { platform: string; url: string | null; domain: string | null; status: 'read' | 'recalled' | 'blocked' | 'reading' | 'not linked' | 'not attached' | 'unread'; note: string | null }
export interface Swarm {
  agents: SwarmAgent[];
  totals: { agents: number; running: number; done: number; failed: number; people: number | null; events: number | null; projects?: number | null; cached?: number; sources: number; bySite?: Record<string, number> | null;
    /** distinct pages read, the server's own count (core Swarm.totals.pages) */
    pages?: number | null;
    /** profiles read per network (linkedin, instagram, x, tiktok), core's own count; a network with none is absent */
    profilesRead?: Record<string, number> | null };
  settled: boolean;
  from: 'server' | 'stream';
  /** the picked person's own profiles, from the server (absent on the stream's view) */
  profiles?: SwarmProfile[] | null;
  /** bumps when verified ties change what the briefing can say */
  revision?: number | null;
  /** the live run: how many lanes it has now, tokens spent, when it ends */
  run?: {
    width: number | null; tokens: number | null; endsAt: number | null; startedAt: number | null;
    /** core's run fields: the most lanes it may grow to, lanes busy now, the model id as the endpoint reports it, where it runs */
    maxWidth?: number | null; inUse?: number | null; model?: string | null; gpuLabel?: string | null; active?: boolean | null;
    /** the run is set up but has not started (core sends it in the first reply after a pick); model calls in flight now */
    planned?: boolean | null; callsInFlight?: number | null;
    /** the most lanes the run had at once */
    peak?: number | null;
    /** core's cumulative counters for this run (absent until core sends them; never computed here): model calls,
     * tool calls by tool, agent steps, and model calls per second now */
    modelCalls?: number | null; toolCalls?: Record<string, number> | null; steps?: number | null; callsPerSecond?: number | null;
    /** distinct pages read, findings saved, of those verified, and the GPU ceiling (core #110; absent until sent) */
    pagesRead?: number | null; findings?: number | null; verified?: number | null; ceiling?: number | null;
  } | null;
}

/** the queue's own words for a result it already had */
const CACHED = /\((?:cached|already researched)[^)]*\)/i;
const STATUSES: SwarmStatus[] = ['queued', 'running', 'extracting', 'done', 'failed', 'cached'];
const sstr = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const tms = (v: unknown): number | null => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A source's short name, for clustering: Devpost, Luma, GitHub and the other known sites by name, else the site's domain. */
export function sourceOf(url: string | null, agent = ''): string {
  const host = hostname(url) ?? '';
  const s = `${host} ${agent}`.toLowerCase();
  if (/devpost/.test(s)) return 'Devpost';
  if (/lu\.?ma|luma/.test(s)) return 'Luma';
  if (/github/.test(s)) return 'GitHub';
  if (/linkedin/.test(s)) return 'LinkedIn';
  if (/instagram/.test(s)) return 'Instagram';
  if (/tiktok/.test(s)) return 'TikTok';
  if (/eventbrite/.test(s)) return 'Eventbrite';
  // no known site name: the domain itself (stephenni.ca), never a guessed name made from it ("Stephenni")
  return host || 'Web';
}

/** core's site keys as tile names */
const SITE_NAMES: Record<string, string> = { devpost: 'Devpost', github: 'GitHub', linkedin: 'LinkedIn', instagram: 'Instagram', tiktok: 'TikTok', x: 'X', youtube: 'YouTube', luma: 'Luma', personal: 'Your site' };
/** The tile a row belongs to: core's own site key when it sends one (web pages fall back to their host's name). */
export const siteLabel = (a: Pick<SwarmAgent, 'site' | 'source'>): string => (a.site && SITE_NAMES[a.site]) || a.source;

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

/** Server rows without a page get the stream's page for the same job (matched as in markRecalled). */
export function joinPages(server: Swarm, stream: Swarm | null): Swarm {
  if (!stream || server.agents.every((a) => a.url)) return server;
  const pages = stream.agents.filter((a) => a.url).map((a) => ({ id: a.url!.toLowerCase().replace(/^https?:\/\/(www\.)?/, ''), a }));
  const used = new Set<string>();
  const agents = server.agents.map((a) => {
    if (a.url || !a.key || a.key.length < 3) return a;
    const k = a.key;
    const hit = pages.find((p) => { if (used.has(p.id)) return false; const i = p.id.indexOf(k); return i >= 0 && (i === 0 || /[/.@]/.test(p.id[i - 1])) && (i + k.length === p.id.length || /[/.?#]/.test(p.id[i + k.length])); });
    if (!hit) return a;
    used.add(hit.id);
    return { ...a, url: hit.a.url, host: a.host ?? hit.a.host, found: a.found ?? hit.a.found };
  });
  return { ...server, agents };
}

/** The live run's shape, from whatever the server sends (lanes, tokens, deadline); null when it sends none. */
function runOf(r: Record<string, unknown>, t: Record<string, unknown>, agents: SwarmAgent[]): Swarm['run'] {
  const o = (r.run && typeof r.run === 'object' ? r.run : {}) as Record<string, unknown>;
  const slots = agents.map((a) => a.slot).filter((x): x is number => x != null);
  const width = num(o.width) ?? num(o.slots) ?? num(r.width) ?? num(t.width) ?? num(t.slots) ?? (slots.length ? Math.max(...slots) + (slots.includes(0) ? 1 : 0) : null);
  const tok = num(o.tokensThisRun) ?? num(o.tokens) ?? num(t.tokens) ?? (agents.some((a) => a.tokens != null) ? agents.reduce((s, a) => s + (a.tokens ?? 0), 0) : null);
  const endsAt = tms(o.endsAt) ?? tms(r.endsAt) ?? tms(o.deadline);
  const startedAt = tms(o.startedAt) ?? tms(r.startedAt);
  const maxWidth = num(o.maxWidth), inUse = num(o.slotsInUse) ?? num(o.inUse);
  const model = sstr(o.model), gpuLabel = sstr(o.gpuLabel), active = typeof o.active === 'boolean' ? o.active : null;
  const planned = o.planned === true ? true : null, callsInFlight = num(o.gpuCallsInFlight), peak = num(o.peak);
  const modelCalls = num(o.modelCalls), steps = num(o.steps), callsPerSecond = num(o.callsPerSecond);
  const pagesRead = num(o.pagesRead), findings = num(o.findings), verified = num(o.verified), ceiling = num(o.ceiling);
  const toolCalls = o.toolCalls && typeof o.toolCalls === 'object' ? Object.fromEntries(Object.entries(o.toolCalls as Record<string, unknown>).filter(([, v]) => num(v) != null)) as Record<string, number> : null;
  return width == null && tok == null && endsAt == null && maxWidth == null && modelCalls == null ? null
    : { width, tokens: tok, endsAt, startedAt, maxWidth, inUse, model, gpuLabel, active, planned, callsInFlight, peak, modelCalls, toolCalls, steps, callsPerSecond, pagesRead, findings, verified, ceiling };
}

function normalize(raw: unknown): Swarm | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.agents)) return null;
  const agents: SwarmAgent[] = r.agents.flatMap((a, i) => {
    if (!a || typeof a !== 'object') return [];
    const o = a as Record<string, unknown>;
    const f = o.found && typeof o.found === 'object' ? (o.found as Record<string, unknown>) : null;
    // a row the server says was recalled from store (any of the names it may use) reads as recalled
    const recalled = o.recalled === true || o.readNow === false || o.fromStore === true;
    const status = recalled && (o.status === 'done' || o.status === 'cached') ? 'cached' : STATUSES.includes(o.status as SwarmStatus) ? (o.status as SwarmStatus) : 'queued';
    const url = sstr(o.url) ?? sstr(o.sourceUrl) ?? (typeof o.source === 'string' && /^https?:/.test(o.source) ? o.source : null);
    // GPU agents carry gpu = { role, slot, goal, steps, model, ranOn, promptTokens, completionTokens, found }
    const g = o.gpu && typeof o.gpu === 'object' ? (o.gpu as Record<string, unknown>) : null;
    const steps = Array.isArray(g?.steps) ? (g!.steps as unknown[]).flatMap((x) => {
      const st = x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
      const tool = st ? sstr(st.tool) : null;
      return st && tool ? [{ tool, arg: typeof st.arg === 'string' ? st.arg : '', ms: num(st.ms), ok: st.ok !== false, note: sstr(st.note) }] : [];
    }) : undefined;
    const pt = num(g?.promptTokens), ct = num(g?.completionTokens);
    return [{
      id: String(o.id ?? i),
      kind: typeof o.kind === 'string' ? o.kind : '',
      label: typeof o.label === 'string' ? o.label : typeof o.kind === 'string' ? o.kind : 'Agent',
      source: url ? sourceOf(url) : typeof o.source === 'string' && o.source ? sourceOf(/^https?:/.test(o.source) ? o.source : null, o.source) : 'Web',
      status,
      // a recalled result has no duration of its own in this session
      ms: status === 'cached' ? null : num(o.ms),
      ...(typeof o.label === 'string' ? { key: keyOf(o.label) } : {}),
      found: f ? { people: num(f.people) ?? 0, events: num(f.events) ?? 0, projects: num(f.projects) ?? 0, links: num(f.links) ?? 0 } : null,
      url,
      title: sstr(o.title),
      host: sstr(o.domain) ?? hostname(url) ?? (typeof o.source === 'string' && !/^https?:/.test(o.source) ? o.source : null),
      depth: num(o.depth) ?? undefined,
      ...(g?.ring === 'own' || g?.ring === 'event' ? { ring: g.ring } : {}),
      parentId: sstr(o.parentId),
      startedAt: tms(o.startedAt),
      finishedAt: tms(o.finishedAt),
      slot: num(g?.slot) ?? num(o.slot),
      role: sstr(g?.role) ?? sstr(o.role),
      model: sstr(g?.model) ?? sstr(o.model),
      tokens: num(o.tokens) ?? (pt != null || ct != null ? (pt ?? 0) + (ct ?? 0) : null),
      ...(g ? { goal: sstr(g.goal) ?? sstr(o.goal), steps: steps ?? [], promptTokens: pt, completionTokens: ct } : {}),
      site: sstr(o.site),
      shortTitle: sstr(o.shortTitle),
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
      projects: num(t.projects),
      pages: num(t.pages),
      cached: num(t.cached) ?? count('cached'),
      sources: num(t.sources) ?? new Set(agents.map((a) => a.source)).size,
      bySite: t.bySite && typeof t.bySite === 'object' ? Object.fromEntries(Object.entries(t.bySite as Record<string, unknown>).filter(([, v]) => num(v) != null)) as Record<string, number> : null,
      profilesRead: t.profilesRead && typeof t.profilesRead === 'object' ? Object.fromEntries(Object.entries(t.profilesRead as Record<string, unknown>).filter(([, v]) => (num(v) ?? 0) > 0).map(([k, v]) => [k.toLowerCase(), num(v)!])) : null,
    },
    settled: r.settled === true,
    profiles: Array.isArray(r.profiles) ? (r.profiles as unknown[]).flatMap((x) => {
      const o = x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
      const platform = o ? sstr(o.platform) : null;
      return o && platform && typeof o.status === 'string' ? [{ platform: platform.toLowerCase(), url: sstr(o.url), domain: sstr(o.domain), status: o.status as SwarmProfile['status'], note: sstr(o.note) }] : [];
    }) : null,
    from: 'server',
    revision: num(r.revision),
    run: runOf(r, t, agents),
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
      url: first.url ?? null,
      host: hostname(first.url ?? null),
      startedAt: tms(first.at),
      finishedAt: last !== first ? tms(last.at) : null,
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

// the companion's swarm, shared so other cards (a person's sources) read it without polling again
let shared: Swarm | null = null;
const subs = new Set<() => void>();
const share = (s: Swarm | null) => { if (s !== shared) { shared = s; for (const f of subs) f(); } };
/** The swarm the companion last showed (null when none). */
export function useLatestSwarm(): Swarm | null {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => shared, () => null);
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
    // while the world builds, one read can take several seconds; more reads start alongside it so the stored
    // pages show as soon as any answers (an older answer never replaces a newer one)
    let sent = 0, applied = 0, inFlight = 0;
    const read = async (followUp: boolean) => {
      const n = ++sent;
      inFlight++;
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/swarm`);
        if (res.status === 404) { if (!stop) setMissing(true); return; }
        const s = res.ok ? normalize(await res.json()) : null;
        if (stop) return;
        if (s && n > applied) { applied = n; setServer(s); }
        if (!followUp) return;
        const busy = !s || !s.settled || s.totals.running > 0 || useRooms.getState().phase === 'building';
        t = setTimeout(tick, busy ? 400 : 3000);
      } catch {
        if (!stop && followUp) t = setTimeout(tick, 2000);
      } finally { inFlight--; }
    };
    const tick = () => { void read(true); };
    // a slow read is joined by another each second (at most three at once, only while building)
    const extra = setInterval(() => {
      if (!stop && inFlight > 0 && inFlight < 3 && sent < 60 && chunkLoaded() && useRooms.getState().phase === 'building') void read(false); // overlap only once the world's chunk is in
    }, 1000);
    tick();
    return () => { stop = true; clearInterval(extra); if (t) clearTimeout(t); };
  }, [sessionId, live, missing]);
  const derived = useMemo(() => (live ? fromStream(evs, graph, phase === 'ready') : null), [evs, graph, phase, live]);
  // both are real. The server's job table is the truth (it knows what was recalled from an earlier
  // session); the stream also carries notes that are not jobs, and the job table can lag it early on,
  // so the stream is shown only while the table is clearly behind, with the table's recalled rows marked.
  const out = useMemo(() => {
    if (!live) return null;
    if (server && derived && server.agents.length < derived.agents.length * 0.8) {
      // the stream's rows, but the server's run and the larger of each total (a count never steps back)
      const m = markRecalled(derived, server);
      const most = (a: number | null | undefined, b: number | null | undefined) => (a == null ? b ?? null : b == null ? a : Math.max(a, b));
      return { ...m, run: server.run ?? m.run, revision: server.revision ?? m.revision, profiles: server.profiles ?? null,
        totals: { ...m.totals, profilesRead: server.totals.profilesRead ?? null, pages: server.totals.pages ?? null, people: most(m.totals.people, server.totals.people), events: most(m.totals.events, server.totals.events), projects: most(m.totals.projects, server.totals.projects) } };
    }
    return server ? joinPages(server, derived) : derived;
  }, [live, server, derived]);
  useEffect(() => { share(out); }, [out]);
  return out;
}
