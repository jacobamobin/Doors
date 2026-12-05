/**
 * The frame driver. requestAnimationFrame advances the shared clock; `window.__rooms.tick(s)`
 * advances it deterministically (for hidden tabs and automated checks) and renders once.
 */
import { clock } from '@/state/clock';

type Renderer = () => void;
let render: Renderer | null = null;
let started = false;
let last = 0;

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
    render?.();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  const w = window as unknown as { __rooms?: Record<string, unknown> };
  w.__rooms = {
    ...(w.__rooms ?? {}),
    tick(seconds: number) {
      const steps = Math.max(1, Math.round(seconds * 60));
      for (let i = 0; i < steps; i++) clock.advance(seconds / steps);
      render?.();
      return clock.now;
    },
    clock,
  };
}
