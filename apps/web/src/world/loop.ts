/**
 * The frame driver. requestAnimationFrame advances the shared clock; `window.__rooms.tick(s)`
 * advances it deterministically (for hidden tabs and automated checks) and renders once.
 */
import { clock } from '@/state/clock';

type Renderer = () => void;
let render: Renderer | null = null;
let started = false;
let last = 0;
let covered = false;
let lastCovered = 0;
let paused = false;
/** true while `__rooms.tick` drives frames by hand: the world must not skip them as idle */
let forced = false;
export const forcing = () => forced;

/**
 * While an opaque full-screen UI covers the map, the world draws about once a second (enough to keep
 * its buffers warm) instead of every frame; the clock keeps running, so it resumes where it would be.
 */
export function setCovered(c: boolean) {
  covered = c;
  lastCovered = 0;
}

/**
 * Stop drawing altogether (the landing story shows over a still map) and start again on false. Unlike
 * setCovered this is not a reveal: it never starts the entrance. The clock keeps running.
 */
export function setPaused(p: boolean) {
  paused = p;
}

export function setRenderer(r: Renderer | null) {
  render = r;
}
/** Clear the renderer only if it is still this one (a late dispose must not stop a newer world). */
export function clearRenderer(r: Renderer) {
  if (render === r) render = null;
}

export function startLoop() {
  if (started || typeof window === 'undefined') return;
  started = true;
  last = performance.now();
  const frame = (now: number) => {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    clock.advance(dt);
    if (paused) { /* nothing drawn */ }
    else if (!covered) render?.();
    else if (now - lastCovered > 1000) { lastCovered = now; render?.(); }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  const w = window as unknown as { __rooms?: Record<string, unknown> };
  w.__rooms = {
    ...(w.__rooms ?? {}),
    tick(seconds: number) {
      const steps = Math.max(1, Math.round(seconds * 60));
      forced = true;
      try {
        for (let i = 0; i < steps; i++) clock.advance(seconds / steps);
        render?.();
      } finally { forced = false; }
      return clock.now;
    },
    clock,
  };
}
