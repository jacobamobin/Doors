/**
 * fetch that keeps trying: a slow or dropped connection must not leave a hole in the map. Retries on
 * network errors and on 5xx/408/429, with backoff (0.5 s, 1 s, 2 s ... up to 8 s), `tries` times in
 * all; a 404 is final. Resolves null when it gives up.
 */
export async function fetchRetry(url: string, tries = 6): Promise<Response | null> {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, i ? { cache: 'reload' } : undefined);
      if (r.ok) return r;
      if (r.status < 500 && r.status !== 408 && r.status !== 429) return null;
    } catch { /* offline, reset, timed out: try again */ }
    await new Promise((ok) => setTimeout(ok, Math.min(8000, 500 * 2 ** i)));
  }
  return null;
}
