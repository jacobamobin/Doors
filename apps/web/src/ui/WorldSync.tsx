'use client';
/**
 * Tells the world what the UI is doing to it: how much of the screen the companion panel (desktop:
 * its right edge), the bottom sheet (phone: its height) and the live dock cover, so fly-tos frame in
 * what is left and the map's controls stand clear; the open person page (re-applied when a fresh world
 * comes up, e.g. a ?p= deep link before the map has loaded); and the landing story's pause.
 */
import { useEffect } from 'react';
import { world, type WorldApi } from '@/world/instance';
import { usePersonView } from '@/state/person';

const PHONE = 700; // the CSS's phone breakpoint

let paused = false;
let lastInsets = '';
let seen: WorldApi | null = null;

/** Stop drawing the world (under the landing story) or start again; never plays the entrance. */
export function pauseWorld(p: boolean) {
  if (paused === p) return;
  paused = p;
  try { world()?.setPaused(p); } catch { /* the map may not be up */ }
}

function covered(): { left?: number; bottom?: number } | null {
  const vw = window.innerWidth, vh = window.innerHeight;
  const panel = document.querySelector<HTMLElement>('aside.companion:not(.off)');
  const dock = document.querySelector<HTMLElement>('.sw-dock');
  if (!panel && !dock) return null; // the world's own guess
  const out: { left?: number; bottom?: number } = {};
  if (panel) {
    const r = panel.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && r.top < vh) {
      if (vw <= PHONE) out.bottom = Math.round(vh - r.top);
      else out.left = Math.round(r.right);
    }
  }
  if (dock) {
    const r = dock.getBoundingClientRect();
    if (r.height > 0 && r.top < vh) out.bottom = Math.max(out.bottom ?? 0, Math.round(vh - r.top));
  }
  return out;
}

export function WorldSync() {
  useEffect(() => {
    const sync = () => {
      const w = world();
      if (!w) return;
      const fresh = w !== seen;
      seen = w;
      const ins = covered();
      const key = JSON.stringify(ins);
      if (fresh || key !== lastInsets) {
        lastInsets = key;
        try { w.setInsets(ins); } catch { /* an older world */ }
      }
      if (fresh) {
        const id = usePersonView.getState().id;
        try {
          if (id) w.highlightPerson(id, { toViewer: 'orange', others: 'grey' });
          if (paused) w.setPaused(true);
        } catch { /* an older world */ }
      }
    };
    sync();
    // the sheet and panel move by transitions and drags as well as resizes: a cheap look a few times a second
    const t = setInterval(sync, 400);
    window.addEventListener('resize', sync);
    document.addEventListener('transitionend', sync, true);
    return () => {
      clearInterval(t);
      window.removeEventListener('resize', sync);
      document.removeEventListener('transitionend', sync, true);
    };
  }, []);
  return null;
}
