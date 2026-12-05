/**
 * Same-origin proxy for public profile photos, so they can be drawn into the WebGPU portrait atlas
 * (a cross-origin image without CORS headers would taint the canvas). Images only, 2 MB cap,
 * public hosts only.
 */
export const runtime = 'nodejs';

const PRIVATE = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?|.*\.local$|.*\.internal$)/i;

export async function GET(req: Request) {
  const raw = new URL(req.url).searchParams.get('u');
  let target: URL;
  try {
    target = new URL(raw ?? '');
  } catch {
    return new Response('bad url', { status: 400 });
  }
  if (!/^https?:$/.test(target.protocol) || PRIVATE.test(target.hostname)) return new Response('not allowed', { status: 400 });
  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(6000), headers: { accept: 'image/*' }, redirect: 'follow' });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.startsWith('image/')) return new Response('not an image', { status: 502 });
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > 2_000_000) return new Response('too large', { status: 413 });
    const body = await res.arrayBuffer();
    if (body.byteLength > 2_000_000) return new Response('too large', { status: 413 });
    return new Response(body, { headers: { 'content-type': type, 'cache-control': 'public, max-age=604800, immutable' } });
  } catch {
    return new Response('fetch failed', { status: 502 });
  }
}
