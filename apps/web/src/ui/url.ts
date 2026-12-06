/**
 * URL parsing, cached. The agent stream's lists and counters re-read the same few thousand page URLs on every
 * update, and building a URL object each time was a large share of the page's script time during a run.
 */
type Parts = { hostname: string; origin: string; pathname: string } | null;
const cache = new Map<string, Parts>();

export function parseUrl(u: string | null | undefined): Parts {
  if (!u) return null;
  let p = cache.get(u);
  if (p !== undefined) return p;
  try { const x = new URL(u); p = { hostname: x.hostname, origin: x.origin, pathname: x.pathname }; } catch { p = null; }
  if (cache.size > 20000) cache.clear();
  cache.set(u, p);
  return p;
}

/** "https://www.devpost.com/x" -> "devpost.com"; null when it is not a URL */
export const hostname = (u: string | null | undefined): string | null => parseUrl(u)?.hostname.replace(/^www\./, '') ?? null;
