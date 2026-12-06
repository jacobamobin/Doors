'use client';
/**
 * The person view: which person the companion shows, the trail back (person to person), and what the
 * map showed before it opened (restored on close). Deep link: ?p=<personId>.
 */
import { create } from 'zustand';
import type { NodeRef } from '@rooms/core';
import { useRooms } from './store';
import { openView, viewClock } from './view';
import { connectionsOf, otherEnd } from './graph';
import { world } from '@/world/instance';

interface PersonViewState {
  id: string | null;
  /** people opened before this one, to walk back through */
  trail: string[];
  /** opened from a door: that door's own action leads the page */
  action: { label: string; ask: string } | null;
  open(id: string, action?: { label: string; ask: string } | null): void;
  back(): void;
  close(): void;
}

let before: { highlight: ReturnType<typeof useRooms.getState>['highlight'] } | null = null;

const setUrl = (id: string | null) => {
  if (typeof window === 'undefined') return;
  const u = new URL(window.location.href);
  if (id) u.searchParams.set('p', id); else u.searchParams.delete('p');
  window.history.replaceState(null, '', u);
};

/** On the map: fly to them, their face forward (selected), their ties and events lit. */
function showOnMap(id: string) {
  const s = useRooms.getState();
  const g = s.graph;
  if (!g?.people[id]) return;
  const r: NodeRef = { kind: 'person', id };
  const edges = connectionsOf(g, r);
  const nodes: NodeRef[] = [r, ...edges.map((e) => otherEnd(e, r))].slice(0, 40);
  s.setHighlight({ nodes, edges });
  if (!s.selected || s.selected.kind !== 'person' || s.selected.id !== id) s.select(r);
  try { world()?.flyTo(r); } catch { /* the map may not be up */ }
  // the world's person view: their ties to you in orange, the people they built with in grey
  try { world()?.highlightPerson?.(id, { toViewer: 'orange', others: 'grey' }); } catch { /* not up */ }
}

export const usePersonView = create<PersonViewState>((set, get) => ({
  id: null,
  trail: [],
  action: null,
  open(id, action = null) {
    const cur = get().id;
    if (cur === id) { if (action) set({ action }); return; }
    viewClock.at = Date.now();
    if (!cur) before = { highlight: useRooms.getState().highlight };
    set({ id, action, trail: cur ? [...get().trail, cur].slice(-12) : [] });
    setUrl(id);
    showOnMap(id);
  },
  back() {
    const t = get().trail;
    if (!t.length) { get().close(); return; }
    const prev = t[t.length - 1];
    set({ id: prev, action: null, trail: t.slice(0, -1) });
    setUrl(prev);
    showOnMap(prev);
  },
  close() {
    if (!get().id) return;
    set({ id: null, action: null, trail: [] });
    setUrl(null);
    const s = useRooms.getState();
    if (s.selected?.kind === 'person') s.select(null);
    try { world()?.highlightPerson?.(null); } catch { /* not up */ }
    s.setHighlight(before?.highlight ?? null); // the answer's highlight comes back
    before = null;
    try { world()?.flyHome(); } catch { /* the map may not be up */ }
  },
}));

// any person selected anywhere (a face on the map, a card row, an answer) opens their page; you are not a page
useRooms.subscribe((s, prev) => {
  const sel = s.selected;
  if (sel === prev.selected || !sel || sel.kind !== 'person') return;
  if (s.graph && sel.id === s.graph.meId) return;
  if (usePersonView.getState().id !== sel.id) usePersonView.getState().open(sel.id);
});

openView.person = () => usePersonView.getState().id;
