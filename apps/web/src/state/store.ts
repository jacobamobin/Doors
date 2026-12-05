'use client';
import { create } from 'zustand';
import type { AgentEvent, Edge, Graph, NodeRef } from '@rooms/core';
import { api, type Candidate, type Stats } from './api';
import { clock } from './clock';
import { indexGraph, sameRef, visible, type Index } from './graph';
import { resolveLocal } from '@/catalog/local';

export type Phase = 'enter' | 'candidates' | 'building' | 'ready';

export type Part =
  | { type: 'Lead'; props: { text: string } }
  | { type: 'PersonCard'; props: { personId: string; why?: string } }
  | { type: 'PeopleRow'; props: { title?: string; people: { personId: string; reason: string; sourceUrl?: string }[] } }
  | { type: 'PathView'; props: { from: string; to: string } }
  | { type: 'EventCard'; props: { eventId: string } }
  | { type: 'PlaceCard'; props: { placeId: string } }
  | { type: 'DoorAnswer'; props: { target: NodeRef; mode: 'in' | 'hired' } }
  | { type: 'IntroCard'; props: { personId: string } };

export interface Answer {
  id: number;
  query: string;
  chips: NodeRef[];
  at: number;
  parts: Part[];
}

export interface RoomsState {
  phase: Phase;
  name: string;
  origin: { lat: number; lng: number } | null;
  sessionId: string | null;
  candidates: Candidate[] | null;
  pickedEmpty: boolean;
  graph: Graph | null;
  index: Index | null;
  /** node id → clock time it appeared on screen; the first-run sequence paces these. */
  revealed: Map<string, number>;
  revealVersion: number;
  agentEvents: AgentEvent[];
  stats: Stats;
  selected: NodeRef | null;
  hovered: NodeRef | null;
  highlight: { nodes: NodeRef[]; edges: Edge[] } | null;
  timeCursor: number | null;
  view: 'map' | 'network';
  chips: NodeRef[];
  filter: string;
  introYes: string[];
  answers: Answer[];
  error: string | null;
  /** clock time the build started and the time phase became ready */
  builtAt: number | null;
  readyAt: number | null;

  start(name: string, loc: { lat: number; lng: number }): Promise<void>;
  pick(candidateId: string): Promise<void>;
  skip(): void;
  select(n: NodeRef | null): void;
  hover(n: NodeRef | null): void;
  setHighlight(h: RoomsState['highlight']): void;
  setTime(t: number | null): void;
  toggleView(): void;
  setFilter(f: string): void;
  addChip(n: NodeRef): void;
  removeChip(n: NodeRef): void;
  ask(query: string, parts?: Part[]): void;
  confirmIntro(bridgeId: string): void;
  dismissAnswer(id: number): void;
}

const queue: string[] = [];
let stopStream: (() => void) | null = null;
let refetchPending = false;
let lastRefetch = -10;
let lastAgentAt = 0;
let answerId = 1;

export const useRooms = create<RoomsState>((set, get) => {
  const refetch = async () => {
    const id = get().sessionId;
    if (!id) return;
    const raw = await (await api()).graph(id);
    const g = visible(raw);
    const { revealed, phase } = get();
    // New nodes join the reveal queue: events and places first so people have somewhere to rise from.
    const fresh = [
      ...Object.keys(g.events),
      ...Object.keys(g.places),
      ...Object.keys(g.people),
    ].filter((k) => !revealed.has(k) && !queue.includes(k));
    if (phase === 'ready') for (const k of fresh) revealed.set(k, clock.now);
    else queue.push(...fresh);
    set({ graph: g, index: indexGraph(g), revealVersion: get().revealVersion + 1 });
  };
  const scheduleRefetch = () => {
    if (refetchPending) return;
    refetchPending = true;
    const wait = Math.max(0, 1 - (clock.now - lastRefetch));
    clock.after(wait, () => {
      refetchPending = false;
      lastRefetch = clock.now;
      refetch().catch((e) => console.warn('graph refetch failed', e));
    });
  };

  // Drain the reveal queue: at least 8 per second, faster when it is long, so a cached name still
  // finishes quickly and a 2,000-person graph arrives as a swarm rather than a 4-minute trickle.
  let credit = 0;
  clock.onTick((dt) => {
    if (!queue.length) return;
    const rate = Math.min(400, Math.max(8, queue.length / 4));
    credit += dt * rate;
    if (credit < 1) return;
    const { revealed } = get();
    while (credit >= 1 && queue.length) {
      revealed.set(queue.shift()!, clock.now);
      credit -= 1;
    }
    if (!queue.length) credit = 0;
    set({ revealVersion: get().revealVersion + 1 });
  });

  const goReady = () => {
    if (get().phase !== 'building') return;
    set({ phase: 'ready', readyAt: clock.now });
  };

  const pollStats = async () => {
    try {
      set({ stats: await (await api()).stats() });
    } catch {
      /* counters are decoration */
    }
  };

  return {
    phase: 'enter',
    name: '',
    origin: null,
    sessionId: null,
    candidates: null,
    pickedEmpty: false,
    graph: null,
    index: null,
    revealed: new Map(),
    revealVersion: 0,
    agentEvents: [],
    stats: { sessions: 0, agentsRunning: 0, pagesRead: 0 },
    selected: null,
    hovered: null,
    highlight: null,
    timeCursor: null,
    view: 'map',
    chips: [],
    filter: '',
    introYes: [],
    answers: [],
    error: null,
    builtAt: null,
    readyAt: null,

    async start(name, loc) {
      set({ name: name.trim(), origin: loc, phase: 'candidates', candidates: null, error: null });
      try {
        const a = await api();
        const { sessionId } = await a.createSession({ name: name.trim(), lat: loc.lat, lng: loc.lng, acceptedTerms: true });
        set({ sessionId });
        pollStats();
        clock.every(2, pollStats);
        const poll = async () => {
          const r = await a.candidates(sessionId);
          if (r.status === 'ready') set({ candidates: r.candidates });
          else clock.after(0.6, () => void poll().catch(fail));
        };
        const fail = (e: unknown) => set({ error: 'Could not look you up. ' + String(e) });
        await poll().catch(fail);
      } catch (e) {
        set({ phase: 'enter', error: 'Could not start a session. ' + String(e) });
      }
    },

    async pick(candidateId) {
      const id = get().sessionId;
      if (!id) return;
      const empty = !!get().candidates?.find((c) => c.id === candidateId)?.empty;
      set({ phase: 'building', builtAt: clock.now, pickedEmpty: empty });
      lastAgentAt = clock.now;
      const a = await api();
      await a.pick(id, candidateId);
      await refetch();
      stopStream?.();
      stopStream = a.stream(id, 0, {
        agent: (e) => {
          lastAgentAt = clock.now;
          set({ agentEvents: [...get().agentEvents, e] });
        },
        item: () => scheduleRefetch(),
      });
      const check = () => {
        const s = get();
        if (s.phase !== 'building') return;
        const running = s.agentEvents.length > 0 && clock.now - lastAgentAt < 5;
        const quietFor = clock.now - lastAgentAt;
        if ((!running && quietFor > 5 && !queue.length) || clock.now - (s.builtAt ?? 0) > 60) goReady();
        else clock.after(0.5, check);
      };
      clock.after(empty ? 1.5 : 3, check);
    },

    skip() {
      const { revealed } = get();
      for (const k of queue.splice(0)) revealed.set(k, clock.now);
      set({ revealVersion: get().revealVersion + 1 });
      goReady();
    },

    select(n) {
      set({ selected: n, highlight: null });
    },
    hover(n) {
      if (!sameRef(n, get().hovered) && (n || get().hovered)) set({ hovered: n });
    },
    setHighlight(h) {
      set({ highlight: h });
    },
    setTime(t) {
      set({ timeCursor: t });
    },
    toggleView() {
      set({ view: get().view === 'map' ? 'network' : 'map', filter: '' });
    },
    setFilter(f) {
      set({ filter: f });
    },
    addChip(n) {
      const chips = get().chips.filter((c) => !sameRef(c, n));
      chips.push(n);
      set({ chips: chips.slice(-3) });
    },
    removeChip(n) {
      set({ chips: get().chips.filter((c) => !sameRef(c, n)) });
    },
    ask(query, parts) {
      const s = get();
      const resolved = parts ?? (s.graph && s.index ? resolveLocal(query, s.chips, s.graph, s.index) : []);
      const a: Answer = { id: answerId++, query, chips: s.chips, at: clock.now, parts: resolved };
      set({ answers: [a, ...get().answers].slice(0, 6), chips: [] });
    },
    confirmIntro(bridgeId) {
      if (!get().introYes.includes(bridgeId)) set({ introYes: [...get().introYes, bridgeId] });
    },
    dismissAnswer(id) {
      set({ answers: get().answers.filter((a) => a.id !== id) });
    },
  };
});

export const rooms = () => useRooms.getState();
