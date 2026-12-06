'use client';
import { create } from 'zustand';
import { mergeCandidateList } from './candidates';
import type { AgentEvent, Edge, Graph, NodeRef } from '@rooms/core';
import { api, chatStream, isFixture, type BuildTotals, type Candidate, type Stats } from './api';
import { clock } from './clock';
import { indexGraph, sameRef, visible, type Index } from './graph';
import { revealOrder, sliceGraph } from './appearances';
import { chatLocal } from '@/catalog/local';
import type { Block, ChatAnswer, Step } from '@/catalog/blocks';
import { world } from '@/world/instance';
import { chunkLoaded } from './chunk';

/** When something was last opened on screen (a person page, a card, a city event): a newer view beats the last answer as what "they" means. */
import { openView, viewClock } from './view';
export { viewClock };

export type Phase = 'enter' | 'candidates' | 'building' | 'ready';

export interface Answer {
  id: number;
  query: string;
  chips: NodeRef[];
  at: number;
  /** the agent's tool calls so far, shown as a live trail */
  steps: Step[];
  /** null while the agent is still working */
  blocks: Block[] | null;
  followUps: string[];
  status: 'thinking' | 'done' | 'error';
  /** each person core says the answer names, to link the name to their page (core's mentions) */
  mentions?: { name: string; id: string; kind: 'person' }[];
  /** what the answer was about (core's contextOf), sent with the next question so "them" and "there" resolve */
  context?: ChatContext;
  doneAt?: number;
}
type ChatContext = { people?: string[]; events?: string[]; places?: string[]; companies?: string[]; subject?: string | null };

export interface RoomsState {
  phase: Phase;
  name: string;
  origin: { lat: number; lng: number } | null;
  /** the user shared their location: off means no coordinates leave the page and no here-now */
  located: boolean;
  sessionId: string | null;
  candidates: Candidate[] | null;
  /** the lookup hit its time box: the list is partial and more may arrive (kept polling, merged in) */
  stillLooking: boolean;
  pickedEmpty: boolean;
  /** the candidate you picked: its photo is shown during the launch (you chose it), its handles mark your own profiles */
  picked: Candidate | null;
  /** performance.now() at the pick (the run starts then; the slides may come before the launch) */
  pickedAt: number | null;
  graph: Graph | null;
  index: Index | null;
  /** node id → clock time it appeared on screen; the first-run sequence paces these. */
  revealed: Map<string, number>;
  revealVersion: number;
  agentEvents: AgentEvent[];
  /** live totals for this session from the server (null with the fixture: counted locally) */
  totals: BuildTotals | null;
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
  /** a session from the URL is being reopened (the landing page waits instead of flashing) */
  resuming: boolean;
  /** the launch sequence is on screen: the build may not go ready before its minimum duration */
  launchHold: boolean;
  /** the "how it works" onboarding slides are on screen: the pick is already sent; the launch sequence follows them */
  onboarding: boolean;

  start(name: string, loc: { lat: number; lng: number }, located?: boolean): Promise<void>;
  /** turn location sharing on or off for the running session */
  setLocated(on: boolean, loc?: { lat: number; lng: number }): Promise<void>;
  pick(candidateId: string): Promise<void>;
  /** Reopen a session from the URL (?s=<id>) after a reload or Back. */
  resume(id: string): Promise<void>;
  skip(): void;
  /** Hold or release the move to ready (the launch sequence's minimum duration). Releasing goes ready if the build already settled. */
  holdReady(on: boolean): void;
  /** The onboarding slides are done: the launch sequence starts. */
  finishOnboarding(): void;
  select(n: NodeRef | null): void;
  hover(n: NodeRef | null): void;
  setHighlight(h: RoomsState['highlight']): void;
  setTime(t: number | null): void;
  toggleView(): void;
  setFilter(f: string): void;
  addChip(n: NodeRef): void;
  removeChip(n: NodeRef): void;
  /** Ask the agent. With `blocks` the answer is known already (a card's own button). */
  ask(query: string, blocks?: Block[]): void;
  confirmIntro(bridgeId: string): void;
  dismissAnswer(id: number): void;
}

const queue: string[] = [];
let stopStream: (() => void) | null = null;
let streamFor: string | null = null;
let refetchPending = false;
let lastRefetch = -10;
let lastAgentAt = 0;
/**
 * Agent events arrive one by one (thousands when a session's stream replays from the start); each new array
 * re-runs every list and counter that reads it. They are held here and land in the store at most every 250 ms.
 */
let agentBuf: AgentEvent[] = [];
let agentFlush: ReturnType<typeof setTimeout> | null = null;
/** null until the stream reports build status (the fixture never does) */
let buildDone: boolean | null = null;
/** the server said the shallow build (depth 0-1) is done; deeper work may continue behind it */
let firmReady = false;
let hasReady = false;
let readySyncing = false;
/** when the server's ready last turned on (null while it is off): a ready that flaps off again right
 * after a pick (before the build's jobs are queued) must not end the build */
let readySince: number | null = null;
let answerId = 1;
/** the build settled while the launch sequence held it */
let readyWanted = false;

export const useRooms = create<RoomsState>((set, get) => {
  /**
   * A list from the lookup, merged into what the visitor already sees: people already shown keep their place,
   * new ones join before "None of these", which stays last. Only while the visitor is still choosing.
   */
  const mergeCandidates = (list: Candidate[], still: boolean) => {
    const s = get();
    if (s.phase !== 'candidates' || s.onboarding || s.picked) return;
    const have = s.candidates;
    if (!have) { set({ candidates: list, stillLooking: still }); return; }
    const next = mergeCandidateList(have, list);
    if (next === have) { if (s.stillLooking !== still) set({ stillLooking: still }); return; }
    set({ candidates: next, stillLooking: still });
  };
  const refetch = async () => {
    const id = get().sessionId;
    if (!id) return;
    applyGraph(await (await api()).graph(id));
  };
  const applyGraph = (raw: Graph) => {
    const g = visible(raw);
    const { revealed } = get();
    // New nodes join the reveal queue, in the order they reach the map: rooms and places first so people
    // have somewhere to stand, then people nearest to you outward. A run that is still going keeps
    // adding people through this queue (in small batches, see the drain below), before and after ready.
    const queued = new Set(queue);
    const fresh = [
      ...Object.keys(g.events),
      ...Object.keys(g.places),
      ...Object.keys(g.people),
    ].filter((k) => !revealed.has(k) && !queued.has(k));
    if (fresh.length) {
      queue.push(...fresh);
      const sorted = revealOrder(g, get().origin, queue);
      queue.length = 0;
      queue.push(...sorted);
    }
    set({ graph: g, index: indexGraph(g), revealVersion: get().revealVersion + 1 });
  };
  const scheduleRefetch = (gap = 1) => {
    if (refetchPending) return;
    refetchPending = true;
    const wait = Math.max(0, gap - (clock.now - lastRefetch));
    clock.after(wait, () => {
      refetchPending = false;
      lastRefetch = clock.now;
      refetch().catch((e) => console.warn('graph refetch failed', e));
    });
  };

  // Drain the reveal queue: at least 18 per second, faster when it is long, so a cached name still
  // finishes quickly and a 2,000-person graph arrives as a swarm rather than a 4-minute trickle.
  let credit = 0, batchGap = 0;
  clock.onTick((dt) => {
    if (!queue.length) return;
    // a long queue means the stream is already far ahead: catch up faster; before ready, once the
    // server says so, land the rest within about a second so ready follows the server's beat. After
    // ready the run is still adding people: they come in a steady stream of small batches
    const live = get().phase === 'ready';
    const rate = live ? Math.min(240, Math.max(30, queue.length * 1.5)) : firmReady ? Math.max(80, queue.length * 2.5) : Math.min(400, Math.max(18, queue.length / 1.6));
    credit += dt * rate;
    // a batch lands at most every 100 ms: one layout pass per batch, not one per frame
    batchGap += dt;
    if (credit < 1 || batchGap < 0.1) return;
    batchGap = 0;
    const { revealed } = get();
    while (credit >= 1 && queue.length) {
      revealed.set(queue.shift()!, clock.now);
      credit -= 1;
    }
    if (!queue.length) credit = 0;
    set({ revealVersion: get().revealVersion + 1 });
  });

  // the stream opens with the session, so the candidate search is already visible as it happens
  const openStream = (a: Awaited<ReturnType<typeof api>>, id: string) => {
    if (streamFor === id) return;
    stopStream?.();
    streamFor = id;
    agentBuf = [];
    if (agentFlush) { clearTimeout(agentFlush); agentFlush = null; }
    stopStream = a.stream(id, 0, {
      agent: (e) => {
        lastAgentAt = clock.now;
        agentBuf.push(e);
        agentFlush ??= setTimeout(() => {
          agentFlush = null;
          const add = agentBuf;
          agentBuf = [];
          if (add.length) set({ agentEvents: get().agentEvents.concat(add) });
        }, 250);
      },
      // a new item is a revision: after ready, fetch the graph again (at most every 3 s). Before ready
      // the stream's own graph event brings it, so the whole graph is not polled while the world's
      // chunk and the launch are loading; only once the launch has handed over to a still-building map
      // does it look again, at most every 8 s.
      item: (i) => {
        const s = get();
        // the stream replays from the start: an item for a node already in the graph is not news
        const g = s.graph;
        if (g && i.nodeId && (g.people[i.nodeId] || g.events[i.nodeId] || g.places[i.nodeId])) return;
        if (isFixture()) scheduleRefetch();
        else if (s.phase === 'ready') scheduleRefetch(3);
        else if (s.phase === 'building' && !s.launchHold && chunkLoaded()) scheduleRefetch(3);
      },
      graph: (raw) => {
        applyGraph(raw);
        firmReady = true;
        readySyncing = false;
      },
      candidates: (c) => {
        if (c.status === 'ready' && get().sessionId === id) {
          mergeCandidates(c.candidates, !!c.stillLooking);
          // the stream's list is the lookup's own; the cards' linked profiles come with one look at the API
          a.candidates(id).then((r) => { if (r.status === 'ready' && get().sessionId === id) mergeCandidates(r.candidates, !!r.stillLooking); }).catch(() => {});
        }
      },
      status: (st) => {
        // the server's own ready beat (depth 0-1 done) wins; anything after it is a quiet addition
        if (st.ready != null) hasReady = true;
        if (st.ready) readySince ??= clock.now;
        else if (st.ready === false) { readySince = null; firmReady = false; }
        // the ready beat lands with the graph the stream sends alongside it; if that never comes,
        // fetch it after a short grace
        if (st.ready && !firmReady && !readySyncing) {
          readySyncing = true;
          clock.after(1.5, () => {
            if (firmReady) return;
            refetch().catch(() => {}).finally(() => { firmReady = true; readySyncing = false; });
          });
        }
        const wasDone = buildDone;
        buildDone = st.settled ?? (st.pending + st.running === 0 && st.done + st.dead > 0);
        // the run finished: one last look, so the map holds everyone the agents found
        if (buildDone && !wasDone && get().phase !== 'enter' && get().phase !== 'candidates') scheduleRefetch(1);
        if (st.pagesRead != null) set({ totals: { pagesRead: st.pagesRead, sourcesSearched: st.sourcesSearched ?? 0, peopleFound: st.peopleFound ?? 0, eventsFound: st.eventsFound ?? 0, linksFound: st.linksFound ?? 0 } });
      },
    });
  };

  const watchBuild = (quick: boolean) => {
    const check = () => {
        const s = get();
        if (s.phase !== 'building') return;
        const quietFor = clock.now - lastAgentAt;
        const elapsed = clock.now - (s.builtAt ?? 0);
        // done when the server says the queue is empty (or, without status, after 5 s of quiet),
        // the reveal queue has drained, and the build has been on screen a few seconds
        const settled = buildDone ?? quietFor > 5;
        const beat = hasReady ? firmReady && readySince != null && clock.now - readySince > 1.2 : settled && quietFor > 1.5;
        if ((beat && !queue.length && elapsed > 3) || elapsed > 90) goReady();
        else clock.after(0.5, check);
      };
    clock.after(quick ? 1.5 : 3, check);
  };

  const goReady = () => {
    if (get().phase !== 'building') return;
    if (get().launchHold) { readyWanted = true; return; }
    set({ phase: 'ready', readyAt: clock.now });
    if (!get().graph) refetch().catch(() => {}); // the stream's graph never came: one look now
  };



  /**
   * Dev only (`?s=<id>&replay=1`): play an existing session back as a live run. Nothing is fetched or
   * written after the one read of the graph: the nearest people appear first, then it grows in steps
   * through the same path a refetch takes (applyGraph, the reveal queue), so the map sees what a run does.
   */
  const replayOn = () => process.env.NODE_ENV !== 'production' && typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('replay');
  const replay = (raw: Graph) => {
    const total = Object.keys(raw.people).length;
    const origin = get().origin;
    // a step every 1.5 s, about 1.6x larger than the last, until the whole graph is in
    const steps: number[] = [];
    for (let n = 6; n < total; n = Math.ceil(n * 1.6)) steps.push(n);
    steps.push(total);
    const next = (i: number) => {
      if (i >= steps.length || get().sessionId == null) return;
      applyGraph(sliceGraph(raw, origin, steps[i]));
      clock.after(1.5, () => next(i + 1));
    };
    next(0);
    clock.after(1.5, () => set({ phase: 'ready', readyAt: clock.now }));
  };

  const doResume = async (id: string) => {
      const a = await api();
      let loc: { lat: number; lng: number; located?: boolean } | null = null;
      try { loc = JSON.parse(sessionStorage.getItem('rooms:loc:' + id) ?? 'null'); } catch { /* none */ }
      try {
        const raw = await a.graph(id);
        if (!raw?.meId || !raw.people[raw.meId]) throw new Error('no world yet');
        set({ sessionId: id, name: raw.people[raw.meId].name, origin: loc ? { lat: loc.lat, lng: loc.lng } : { lat: 43.6453, lng: -79.3806 }, located: loc?.located ?? true, phase: 'building', builtAt: clock.now, pickedEmpty: false });
        lastAgentAt = clock.now;
        if (replayOn()) { replay(raw); return; }
        buildDone = null; firmReady = false; hasReady = false; readySince = null;
        openStream(a, id);
        // the graph just read is the current one: no second fetch, and no grace refetch when the
        // stream's ready beat arrives (a still-building world says ready: false and resets this)
        applyGraph(raw);
        firmReady = true;
        // a world you have already watched build comes back whole
        const { revealed } = get();
        for (const k of queue.splice(0)) revealed.set(k, clock.now);
        set({ revealVersion: get().revealVersion + 1 });
        // a reload of a world that already has people opens it at once (with the person page in the URL);
        // a run still going keeps adding to it. Waiting for the server's ready beat here kept a finished
        // world behind "Building your world" for up to 90 s whenever agents were still reading.
        if (Object.keys(raw.people).length > 1) goReady();
        else watchBuild(true);
      } catch {
        // gone or never built: start fresh
        forget();
      }
    };

  return {
    phase: 'enter',
    name: '',
    origin: null,
    located: false,
    sessionId: null,
    candidates: null,
    stillLooking: false,
    pickedEmpty: false,
    picked: null,
    pickedAt: null,
    graph: null,
    index: null,
    revealed: new Map(),
    revealVersion: 0,
    agentEvents: [],
    totals: null,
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
    resuming: false,
    launchHold: false,
    onboarding: false,

    async start(name, loc, located = true) {
      set({ name: name.trim(), origin: loc, located, phase: 'candidates', candidates: null, stillLooking: false, picked: null, error: null });
      try {
        const a = await api();
        const { sessionId } = await a.createSession({ name: name.trim(), ...(located ? { lat: loc.lat, lng: loc.lng } : {}), acceptedTerms: true });
        set({ sessionId });
        remember(sessionId, loc, located);
        // off is explicit on the server too, so no earlier coordinates or here-now linger
        if (!located) a.setLocation?.(sessionId, null).catch(() => {});
        openStream(a, sessionId);
        // one look now (a cached name is ready at once); after that the stream delivers them. The
        // fixture has no candidates event, so it keeps polling.
        const poll = async () => {
          if (get().phase !== 'candidates' || get().sessionId !== sessionId || get().onboarding || (get().candidates && !get().stillLooking)) return;
          const r = await a.candidates(sessionId);
          if (r.status === 'ready') {
            mergeCandidates(r.candidates, !!r.stillLooking);
            // a partial list (the lookup's time box): keep asking, new people are added in place
            if (r.stillLooking) clock.after(4, () => void poll().catch(fail));
          }
          else if (isFixture()) clock.after(0.8, () => void poll().catch(fail));
          else clock.after(6, () => void poll().catch(fail)); // a slow safety net if the stream drops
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
      const chosen = get().candidates?.find((c) => c.id === candidateId);
      // "Start with just my name" ('empty') can be picked before any list has arrived
      const empty = candidateId === 'empty' || !!chosen?.empty;
      set({ stillLooking: false, error: null });
      readyWanted = false;
      // the onboarding slides come first, once per session; the pick is sent and the stream opened right away either way
      const intro = !onboardingSeen(id);
      if (intro) markOnboardingSeen(id);
      const at = { picked: chosen ?? null, pickedAt: performance.now() };
      set(intro ? { onboarding: true, pickedEmpty: empty, ...at } : { phase: 'building', builtAt: clock.now, pickedEmpty: empty, ...at });
      lastAgentAt = clock.now;
      buildDone = null;
      firmReady = false;
      hasReady = false;
      readySince = null;
      const a = await api();
      // the stream starts at once; the pick reply can be slow while the server queues the first jobs
      // the graph comes with the server's ready beat (the stream's graph event), not by polling now
      // a pick the server did not take (tried three times) would leave an empty world building forever: back to the
      // list, refreshed, with a line saying so
      // a pick is safe to send again (the server takes the same pick once), so a dropped or 5xx reply is retried twice before the line shows
      const send = () => a.pick(id, candidateId);
      const again = (ms: number) => () => new Promise((r) => setTimeout(r, ms)).then(send);
      send().catch(again(1200)).catch(again(2500))
        .then(() => (isFixture() ? refetch() : undefined))
        .catch(async (e) => {
          console.warn('pick failed', e);
          if (get().sessionId !== id) return;
          set({ onboarding: false, phase: 'candidates', picked: null, pickedEmpty: false, error: 'That pick did not go through. Pick again.' });
          const r = await a.candidates(id).catch(() => null);
          if (r?.status === 'ready' && get().sessionId === id) set({ candidates: r.candidates, stillLooking: !!r.stillLooking });
        });
      openStream(a, id);
      if (!intro) watchBuild(empty);
    },

    finishOnboarding() {
      const s = get();
      if (!s.onboarding) return;
      set({ onboarding: false });
      if (s.phase !== 'candidates' || !s.sessionId) return;
      set({ phase: 'building', builtAt: clock.now });
      lastAgentAt = clock.now;
      watchBuild(s.pickedEmpty);
    },

    async setLocated(on, loc) {
      const id = get().sessionId;
      set({ located: on, ...(on && loc ? { origin: loc } : {}) });
      if (id) {
        try { sessionStorage.setItem('rooms:loc:' + id, JSON.stringify({ ...(get().origin ?? {}), located: on })); } catch { /* private mode */ }
        const a = await api();
        await a.setLocation?.(id, on ? (loc ?? get().origin) : null).catch(() => {});
        if (!on) {
          // the server drops its here-now edges; drop them here at once
          const g = get().graph;
          if (g) set({ graph: { ...g, edges: g.edges.filter((e) => !(e.kind === 'attended' && e.evidence === "You're here now")) } });
        }
      }
    },

    async resume(id) {
      set({ resuming: true });
      try { await doResume(id); } finally { set({ resuming: false }); }
    },
    holdReady(on) {
      set({ launchHold: on });
      if (!on && readyWanted) { readyWanted = false; goReady(); }
    },

    skip() {
      if (get().launchHold) set({ launchHold: false });
      const { revealed } = get();
      for (const k of queue.splice(0)) revealed.set(k, clock.now);
      set({ revealVersion: get().revealVersion + 1 });
      goReady();
    },

    select(n) {
      if (n) viewClock.at = Date.now();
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
      // the network view takes the whole screen: open answers close as it comes in
      const toNet = get().view === 'map';
      set({ view: toNet ? 'network' : 'map', filter: '', highlight: null, selected: null, ...(toNet ? { answers: [] } : {}) });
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
    ask(query, blocks) {
      const s = get();
      // conversation memory: the last answer's people, events and places, and what is open on screen right now
      const prev = s.answers.find((x) => x.status === 'done' && x.context);
      const pv = openView.person();
      const cityEvId = openView.event();
      const view: NodeRef | null = pv ? { kind: 'person', id: pv } : s.selected && s.selected.kind !== 'niche' ? s.selected : cityEvId && s.graph?.events[cityEvId] ? { kind: 'event', id: cityEvId } : null;
      const convo = { context: prev?.context ?? null, view, viewFirst: !!view && (!prev || viewClock.at > (prev.doneAt ?? 0)) };
      const id = answerId++;
      const a: Answer = { id, query, chips: s.chips, at: clock.now, steps: [], blocks: blocks ?? null, followUps: [], status: blocks ? 'done' : 'thinking' };
      set({ answers: [a, ...get().answers].slice(0, 4), chips: [], selected: null });
      if (blocks) return;
      const patch = (f: (x: Answer) => Partial<Answer>) => set({ answers: get().answers.map((x) => (x.id === id ? { ...x, ...f(x) } : x)) });
      const step = (st: Step) => {
        patch((x) => ({ steps: [...x.steps, st] }));
        world()?.pulse(st.nodes);
      };
      const answer = (r: ChatAnswer) => patch(() => ({ blocks: r.blocks, followUps: r.followUps.slice(0, 3), status: 'done', mentions: Array.isArray(r.mentions) ? r.mentions : [], context: (r as { context?: ChatContext }).context, doneAt: Date.now() }));
      // the browser's own answer, paced on the clock like the agent's tool calls
      const local = () => {
        const { graph, index } = get();
        if (!graph || !index) return answer({ blocks: [{ type: 'text', text: 'Your map is still loading.' }], followUps: [] });
        const r = chatLocal(query, a.chips, graph, index);
        r.steps.forEach((st, i) => clock.after(0.25 + i * 0.5, () => step(st)));
        clock.after(0.25 + r.steps.length * 0.5 + 0.1, () => answer(r.answer));
      };
      if (isFixture() || !s.sessionId) return local();
      chatStream(s.sessionId, query, a.chips, convo, {
        step,
        // the lead sentence shows at once; the rest of the card shimmers until the answer arrives
        lead: (l) => patch((x) => (x.status === 'thinking' && typeof l?.text === 'string' ? { blocks: [{ type: 'text', text: l.text }] } : {})),
        answer,
        done: () => patch((x) => (x.status === 'thinking' ? { status: 'error' } : {})),
        error: (e) => {
          console.warn('chat unavailable, answering from the local graph', e);
          patch(() => ({ steps: [] }));
          local();
        },
      });
    },
    confirmIntro(bridgeId) {
      if (!get().introYes.includes(bridgeId)) set({ introYes: [...get().introYes, bridgeId] });
    },
    dismissAnswer(id) {
      const answers = get().answers.filter((a) => a.id !== id);
      set({ answers });
      // the last answer closed: clear its marks and ease back home
      if (!answers.length) {
        set({ highlight: null, selected: null });
        world()?.flyHome();
      }
    },
  };
});

export const rooms = () => useRooms.getState();

/** The session lives in the URL so reload and Back reopen the same world (not in fixture mode). */
function remember(id: string, loc: { lat: number; lng: number }, located: boolean) {
  if (isFixture() || typeof window === 'undefined') return;
  try { sessionStorage.setItem('rooms:loc:' + id, JSON.stringify({ ...loc, located })); } catch { /* private mode */ }
  const u = new URL(window.location.href);
  u.searchParams.set('s', id);
  window.history.replaceState(null, '', u);
}
function forget() {
  const u = new URL(window.location.href);
  u.searchParams.delete('s');
  window.history.replaceState(null, '', u);
}

// dev builds only: the store on window, for checking answer layouts by hand (useRooms.getState().ask(q, blocks))
if (process.env.NODE_ENV !== 'production' && typeof window !== 'undefined') (window as unknown as { __rooms?: typeof useRooms }).__rooms = useRooms;

/** the onboarding slides show once per session (per tab), so a reload or a reopened session goes straight on */
const ONBOARDING_KEY = 'doors:how-it-works:';
function onboardingSeen(id: string): boolean {
  try { return sessionStorage.getItem(ONBOARDING_KEY + id) === '1'; } catch { return false; }
}
function markOnboardingSeen(id: string) {
  try { sessionStorage.setItem(ONBOARDING_KEY + id, '1'); } catch { /* private mode */ }
}
