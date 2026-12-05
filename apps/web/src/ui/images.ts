/**
 * One queue for every portrait and icon the page loads through the image proxy. A browser opens
 * only six connections per origin over HTTP/1.1, and one is held by the event stream: unthrottled,
 * two hundred portraits would queue API calls (a pick, a chat) behind them. Three at a time leaves
 * room for the API, and things on screen in a panel jump ahead of the map's atlas.
 */
const LIMIT = 3;
type Job = { src: string; urgent: boolean; resolve: (img: HTMLImageElement | null) => void };
const waiting: Job[] = [];
const done = new Map<string, Promise<HTMLImageElement | null>>();
let active = 0;

function pump() {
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
