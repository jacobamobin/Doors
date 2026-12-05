// Public posts about an event, found through web search only. Nothing here logs in, downloads media or looks at faces.
export type PostPlatform = 'instagram' | 'x' | 'tiktok' | 'linkedin' | 'youtube';
export type PostKind = 'reel' | 'post' | 'video';
export interface NormalPost { platform: PostPlatform; url: string; embedUrl: string | null; kind: PostKind; handle: string | null }

/** Normalises a search-result URL to its shortcode form. Returns null for anything that is not a single public post. */
export function normalizePostUrl(raw: string): NormalPost | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.replace(/^(www|m|mobile)\./, '').toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  if (host === 'instagram.com') {
    // /reel/CODE, /p/CODE, /tv/CODE, optionally behind a /username prefix.
    const i = parts.findIndex((p) => p === 'reel' || p === 'reels' || p === 'p' || p === 'tv');
    const code = i >= 0 ? parts[i + 1] : undefined;
    if (!code || !/^[A-Za-z0-9_-]{5,}$/.test(code)) return null;
    const kind: PostKind = parts[i] === 'p' ? 'post' : 'reel';
    const path = kind === 'reel' ? 'reel' : 'p';
    const handle = i > 0 && /^[A-Za-z0-9._]{1,30}$/.test(parts[0]) ? parts[0].toLowerCase() : null;
    return { platform: 'instagram', url: `https://www.instagram.com/${path}/${code}/`, embedUrl: `https://www.instagram.com/${path}/${code}/embed`, kind, handle };
  }
  if (host === 'x.com' || host === 'twitter.com') {
    const i = parts.indexOf('status');
    const id = i > 0 ? parts[i + 1] : undefined;
    if (!id || !/^\d{8,}$/.test(id)) return null;
    return { platform: 'x', url: `https://x.com/${parts[0]}/status/${id}`, embedUrl: null, kind: 'post', handle: parts[0].toLowerCase() };
  }
  if (host === 'tiktok.com') {
    const i = parts.indexOf('video');
    const id = i > 0 ? parts[i + 1] : undefined;
    if (!id || !/^\d{8,}$/.test(id) || !parts[0].startsWith('@')) return null;
    return { platform: 'tiktok', url: `https://www.tiktok.com/${parts[0]}/video/${id}`, embedUrl: `https://www.tiktok.com/embed/v2/${id}`, kind: 'video', handle: parts[0].slice(1).toLowerCase() };
  }
  if (host === 'linkedin.com') {
    if (parts[0] !== 'posts' || !parts[1]) return null;
    return { platform: 'linkedin', url: `https://www.linkedin.com/posts/${parts[1]}`, embedUrl: null, kind: 'post', handle: /^activity-\d/.test(parts[1]) ? null : parts[1].split('_')[0].toLowerCase() };
  }
  if (host === 'youtube.com' || host === 'youtu.be') {
    let id: string | null = null;
    if (host === 'youtu.be') id = parts[0] ?? null;
    else if (parts[0] === 'watch') id = u.searchParams.get('v');
    else if (parts[0] === 'shorts') id = parts[1] ?? null;
    if (!id || !/^[A-Za-z0-9_-]{6,15}$/.test(id)) return null;
    return { platform: 'youtube', url: `https://www.youtube.com/watch?v=${id}`, embedUrl: `https://www.youtube.com/embed/${id}`, kind: parts[0] === 'shorts' ? 'reel' : 'video', handle: null };
  }
  return null;
}

/** The author handle as the search result shows it: "Name (@handle) on Instagram", "@handle on TikTok", or the URL itself. */
export function handleFromHit(p: NormalPost, title: string, snippet: string): string | null {
  if (p.handle) return p.handle;
  const t = `${title} ${snippet}`;
  const m = t.match(/\(@([A-Za-z0-9._]{2,30})\)/) ?? t.match(/@([A-Za-z0-9._]{2,30})\b/);
  return m ? m[1].toLowerCase() : null;
}

/** One key per post: Instagram's shortcode (a reel and a /p/ link to the same code are one post), else the normalised URL. */
export function postKey(raw: string): string {
  const n = normalizePostUrl(raw);
  if (!n) return raw.trim().toLowerCase();
  const code = n.platform === 'instagram' ? /\/(?:reel|p)\/([^/]+)/.exec(n.url)?.[1] : null;
  return code ? `ig:${code}` : n.url.toLowerCase();
}
/** Same author and the same words (case, spacing and links ignored) is one post. Short captions are not compared. */
export function captionKey(author: string | null | undefined, caption: string | null | undefined): string | null {
  const c = (caption ?? '').toLowerCase().replace(/https?:\/\/\S+/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 240);
  return c.length >= 20 ? `${(author ?? '').toLowerCase()}|${c}` : null;
}
/** Keeps the first of each duplicate (by post key, then by author and caption). Rows come in the order to prefer. */
export function dedupePosts<T extends { url: string; author?: string | null; caption?: string | null }>(rows: T[]): { keep: T[]; drop: T[] } {
  const seenK = new Set<string>(), seenC = new Set<string>(), keep: T[] = [], drop: T[] = [];
  for (const r of rows) {
    const k = postKey(r.url), c = captionKey(r.author, r.caption);
    if (seenK.has(k) || (c && seenC.has(c))) { drop.push(r); continue; }
    seenK.add(k); if (c) seenC.add(c); keep.push(r);
  }
  return { keep, drop };
}
