'use client';
/** StreetPass on the client: the opt-in, the passes, the location pings that ride on the session's location call, and the new-pass toast. */
import { create } from 'zustand';
import type { NodeRef, PassOut } from '@rooms/core';
import { useRooms } from './store';
import { isFixture } from './api';
import { world } from '@/world/instance';

export type Pass = PassOut;

interface SpState {
  enabled: boolean;
  loaded: boolean;
  busy: boolean;
  open: boolean;
  passes: Pass[];
  error: string | null;
  /** "You crossed paths with Jay at HackAI": shown for a few seconds when a new pass lands */
  toast: string | null;
  /** Map places (events) of today's passes: the world may glow them. Read-only for the world; the panel pulses them through world().pulse. */
  passPlaces: NodeRef[];
  load(): Promise<void>;
  setEnabled(on: boolean): Promise<void>;
  forget(): Promise<void>;
  setOpen(open: boolean): void;
  pulsePlaces(): void;
  /** Passes from the "Try it" preview (a demo peer): this browser session only, tagged demo, never sent to the
   * server, never counted as real passes (not in `passes`, so not in doors, ties or "Forget"). */
  previewPasses: Pass[];
  addPreviewPass(p: Pass): void;
}

const PREVIEW_KEY = 'doors:streetpass-preview';
const readPreview = (): Pass[] => { try { const v = JSON.parse(sessionStorage.getItem(PREVIEW_KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
/** a preview pass: its person id says so, wherever it travels */
export const isPreviewPass = (p: Pass) => p.personId.startsWith('preview:');

const PING_EVERY_MS = 60_000;
let timer: ReturnType<typeof setInterval> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

const sid = () => (isFixture() ? null : useRooms.getState().sessionId);
const torontoDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date(iso));
export const isToday = (p: Pass) => torontoDay(p.lastAt) === torontoDay(new Date().toISOString());
const key = (p: Pass) => `${p.personId}|${p.eventId ?? ''}|${torontoDay(p.firstAt)}`;

/**
 * Today's real passes as ties from you to the people you met, for the map to draw (once the world has
 * setPassTies). Sample passes are left out: the map has no "sample" tag for them.
 */
const tieMap = (passes: Pass[]) => {
  const w = world() as unknown as { setPassTies?: (p: { personId: string; strength: Pass['strength']; eventId?: string }[] | null) => void } | null;
  if (typeof w?.setPassTies !== 'function') return;
  const today = passes.filter((p) => isToday(p) && !p.demo);
  try { w.setPassTies(today.length ? today.map((p) => ({ personId: p.personId, strength: p.strength, ...(p.eventId ? { eventId: p.eventId } : {}) })) : null); } catch { /* the map may not be up */ }
};

export const useStreetPass = create<SpState>((set, get) => {
  const places = (passes: Pass[]): NodeRef[] => {
    const g = useRooms.getState().graph;
    const ids = [...new Set(passes.filter(isToday).map((p) => p.eventId).filter((x): x is string => !!x && !!g?.events[x]))];
    return ids.map((id) => ({ kind: 'event' as const, id }));
  };
  const apply = (passes: Pass[], enabled: boolean) => {
    const before = new Set(get().passes.map(key));
    const fresh = get().loaded ? passes.filter((p) => !before.has(key(p)) && !p.demo) : [];
    set({ passes, enabled, loaded: true, passPlaces: places(passes) });
    tieMap(passes);
    if (fresh.length) {
      const p = fresh[0];
      set({ toast: `You crossed paths with ${p.name.split(' ')[0]}${p.eventName ? ` at ${p.eventName}` : ''}` });
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => set({ toast: null }), 4200);
      const where = fresh.map((x) => x.eventId).filter((x): x is string => !!x && !!useRooms.getState().graph?.events[x]);
      if (where.length) world()?.pulse(where.map((id) => ({ kind: 'event' as const, id })));
    }
  };
  /** While StreetPass and location are on, send a fresh position every minute (the ping) and re-read the passes. */
  const loop = () => {
    const on = get().enabled && useRooms.getState().located;
    if (on && !timer) {
      timer = setInterval(() => {
        const id = sid();
        if (!id || !get().enabled || !useRooms.getState().located || typeof navigator === 'undefined' || !navigator.geolocation) return;
        navigator.geolocation.getCurrentPosition(async (pos) => {
          const r = await fetch(`/api/sessions/${id}/location`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lat: pos.coords.latitude, lng: pos.coords.longitude }) }).catch(() => null);
          const j = r?.ok ? await r.json().catch(() => null) : null;
          if (j?.newPasses || get().open) await get().load();
        }, () => {}, { timeout: 8000, maximumAge: 30_000 });
      }, PING_EVERY_MS);
    } else if (!on && timer) { clearInterval(timer); timer = null; }
  };
  useRooms.subscribe((s, prev) => { if (s.located !== prev.located) { loop(); if (!s.located && get().enabled) set({ error: null }); } });

  return {
    enabled: false, loaded: false, busy: false, open: false, passes: [], error: null, toast: null, passPlaces: [],
    previewPasses: typeof window === 'undefined' ? [] : readPreview(),
    addPreviewPass(p) {
      const list = [p, ...get().previewPasses.filter((x) => x.personId !== p.personId)].slice(0, 5);
      set({ previewPasses: list, toast: `Demo pass with ${p.name}` });
      try { sessionStorage.setItem(PREVIEW_KEY, JSON.stringify(list)); } catch { /* private mode */ }
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => set({ toast: null }), 4200);
    },
    async load() {
      const id = sid();
      if (!id) return;
      const r = await fetch(`/api/sessions/${id}/streetpass`).catch(() => null);
      if (!r?.ok) return;
      const j = (await r.json()) as { enabled: boolean; encounters: Pass[] };
      apply(j.encounters ?? [], !!j.enabled);
      loop();
    },
    async setEnabled(on) {
      const id = sid();
      if (!id || get().busy) return;
      if (on && !useRooms.getState().located) { set({ error: 'Turn location on first: StreetPass only works while your location is shared.' }); return; }
      set({ busy: true, error: null });
      try {
        const r = await fetch(`/api/sessions/${id}/streetpass`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: on }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) set({ error: j.error ?? 'Could not change StreetPass' });
        else set({ enabled: !!j.enabled });
        loop();
      } finally { set({ busy: false }); }
    },
    async forget() {
      const id = sid();
      if (!id || get().busy) return;
      set({ busy: true, error: null });
      try {
        const r = await fetch(`/api/sessions/${id}/streetpass`, { method: 'DELETE' });
        if (!r.ok) set({ error: 'Could not forget your passes' });
        else { set({ passes: [], enabled: false, passPlaces: [] }); tieMap([]); }
        loop();
      } finally { set({ busy: false }); }
    },
    setOpen(open) {
      set({ open });
      if (open) void get().load().then(() => get().pulsePlaces());
    },
    pulsePlaces() {
      const p = places(get().passes);
      set({ passPlaces: p });
      if (p.length) world()?.pulse(p);
    },
  };
});
