/**
 * Same-origin proxy for public profile photos, so they can be drawn into the WebGPU portrait atlas
 * (a cross-origin image without CORS headers would taint the canvas). Images only, 2 MB cap,
 * public hosts only.
 */
export const runtime = 'nodejs';

const PRIVATE = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?|.*\.local$|.*\.internal$)/i;

// A photo that cannot be fetched answers with a 1×1 transparent PNG, so the page shows initials
// without a failed request in the console. Callers treat a 1-pixel image as "no photo".
const BLANK = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='), (c) => c.charCodeAt(0));
const blank = () => new Response(BLANK, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=3600, s-maxage=3600', 'x-portrait': 'missing' } });
const KEEP = 'public, max-age=604800, s-maxage=604800, stale-while-revalidate=86400, immutable';

// A small in-memory cache of fetched photos: the host has no CDN in front, so without it every cold visitor
// waits on the photo's own host for each of ~170 portraits. Most-recently-used kept, up to 64 MB.
const CACHE_BYTES = 64 * 1024 * 1024;
const cache = new Map<string, { body: ArrayBuffer; type: string } | null>();
let cached = 0;
const remember = (k: string, v: { body: ArrayBuffer; type: string } | null) => {
  const old = cache.get(k);
  if (old) cached -= old.body.byteLength;
  cache.delete(k);
  cache.set(k, v);
  if (v) cached += v.body.byteLength;
  for (const [key, val] of cache) {
    if (cached <= CACHE_BYTES && cache.size <= 4000) break;
    cache.delete(key);
    if (val) cached -= val.body.byteLength;
  }
};

export async function GET(req: Request) {
  const raw = new URL(req.url).searchParams.get('u');
  let target: URL;
  try {
    target = new URL(raw ?? '');
  } catch {
    return new Response('bad url', { status: 400 });
  }
  if (!/^https?:$/.test(target.protocol) || PRIVATE.test(target.hostname)) return new Response('not allowed', { status: 400 });
  const key = target.href;
  if (cache.has(key)) {
    const hit = cache.get(key)!;
    cache.delete(key); cache.set(key, hit); // most recently used
    return hit ? new Response(hit.body, { headers: { 'content-type': hit.type, 'cache-control': KEEP, 'x-portrait': 'hit' } }) : blank();
  }
  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(6000), headers: { accept: 'image/*' }, redirect: 'follow' });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.startsWith('image/')) { if (res.status === 404 || res.ok) remember(key, null); return blank(); }
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > 2_000_000) { remember(key, null); return blank(); }
    const body = await res.arrayBuffer();
    if (body.byteLength > 2_000_000) { remember(key, null); return blank(); }
    remember(key, { body, type });
    return new Response(body, { headers: { 'content-type': type, 'cache-control': KEEP } });
  } catch {
    return blank();
  }
}
