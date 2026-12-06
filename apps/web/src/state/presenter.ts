'use client';
/**
 * Presenter controls for the launch and the onboarding slides: Space holds and continues, → and ← step. The
 * launch reads its time from `vnow()`, a clock that stands still while held and can be moved to a phase's
 * start; live numbers (calls, slots, pages from the server) keep updating while it is held. Held also adds
 * `presenter-hold` to <html>, which pauses the page's CSS animations.
 */
import { create } from 'zustand';

let offset = 0;
let heldAt: number | null = null;

export const usePresenter = create<{ held: boolean }>(() => ({ held: false }));

/** the launch's clock: performance.now(), minus the time spent held and moved by stepping */
export const vnow = () => (heldAt ?? performance.now()) - offset;

export function setHeld(on: boolean) {
  if (on && heldAt == null) heldAt = performance.now();
  else if (!on && heldAt != null) { offset += performance.now() - heldAt; heldAt = null; }
  else return;
  usePresenter.setState({ held: on });
  if (typeof document !== 'undefined') document.documentElement.classList.toggle('presenter-hold', on);
}
export const toggleHeld = () => setHeld(!usePresenter.getState().held);

/** move the launch's clock by ms (forward to step on, backward to replay) */
export function shiftClock(ms: number) { offset -= ms; }

/** a key meant for the page, not for a field being typed in */
export function presenterKey(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return false;
  const t = e.target as HTMLElement | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return false;
  return e.key === ' ' || e.key === 'ArrowRight' || e.key === 'ArrowLeft';
}
