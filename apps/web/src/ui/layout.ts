/**
 * Where the companion sits, for anything that frames the map around it. The panel is 420 px wide at
 * 16 px from the left edge, scaled to 0.8 on screens under 780 px tall (see globals.css, Doors shell).
 */
export const COMPANION_W = 420;
export const COMPANION_LEFT = 16;
export const COMPANION_SHORT_SCALE = 0.8;
export const COMPANION_SHORT_BELOW = 780;
/** space kept clear between the panel and what the map frames */
export const MAP_GUTTER = 32;
/** what an answer framing keeps free on the right (the companion holds the answer on the left now) */
export const ANSWER_RIGHT_PX = MAP_GUTTER;

/** Pixels from the left edge the map should keep clear for the companion (its right edge plus a gutter). */
export function companionReserve(): number {
  if (typeof window === 'undefined') return COMPANION_LEFT + COMPANION_W + MAP_GUTTER;
  const el = document.querySelector('.companion');
  const r = el?.getBoundingClientRect();
  if (r && r.width > 0) return Math.round(r.right + MAP_GUTTER);
  const k = window.innerHeight < COMPANION_SHORT_BELOW ? COMPANION_SHORT_SCALE : 1;
  return Math.round(COMPANION_LEFT + COMPANION_W * k + MAP_GUTTER);
}
