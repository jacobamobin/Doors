/**
 * One queue for every portrait and icon the page loads through the image proxy. The site is served over
 * HTTP/2 (one connection, many streams), so the old limit of three (sized for HTTP/1.1's six connections)
 * only made a cold load of ~170 portraits take 8-15 s. Ten at a time keeps a burst from crowding out API
 * calls (a pick, a chat) while loading a cold world several times faster; things on screen (a panel, the
 * faces the world asks for first) still jump ahead of the rest of the atlas.
 */
import { afterChunk, chunkLoaded } from '@/state/chunk';

const LIMIT = 10;
type Job = { src: string; urgent: boolean; resolve: (img: HTMLImageElement | null) => void };
const waiting: Job[] = [];
const done = new Map<string, Promise<HTMLImageElement | null>>();
let active = 0;

let held = false;
function pump() {
  // nothing starts before the world's JS chunk has arrived: on a slow link portraits would compete with it
  if (!chunkLoaded()) {
    if (!held) { held = true; void afterChunk().then(() => { held = false; pump(); }); }
    return;
  }
  while (active < LIMIT && waiting.length) {
    const i = waiting.findIndex((j) => j.urgent);
    const job = waiting.splice(i >= 0 ? i : 0, 1)[0];
    active++;
    const img = new Image();
    img.decoding = 'async';
    const finish = (ok: boolean) => {
      active--;
      // a 1-pixel image is the proxy saying "no photo"
      job.resolve(ok && img.naturalWidth > 1 ? img : null);
      pump();
    };
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = job.src;
  }
}

/** Resolves with the loaded image, or null when there is no usable photo. Cached per URL. */
export function loadImage(src: string, urgent = false): Promise<HTMLImageElement | null> {
  const have = done.get(src);
  if (have) {
    // promote a queued request when something on screen now needs it
    if (urgent) for (const j of waiting) if (j.src === src) j.urgent = true;
    return have;
  }
  const p = new Promise<HTMLImageElement | null>((resolve) => waiting.push({ src, urgent, resolve }));
  done.set(src, p);
  pump();
  return p;
}
