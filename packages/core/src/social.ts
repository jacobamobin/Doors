// Public posts: parsers for public embed pages and oEmbed answers, @handle and #hashtag extraction, and handle-to-person matching.
// Text and tags only. Nothing here downloads media, reads profile photos or uses anything derived from images or faces
// (Instagram's auto-generated `accessibility_caption` is deliberately ignored).
import * as cheerio from 'cheerio';

export type MentionKind = 'author' | 'mention' | 'collab' | 'tag';
export interface Mention { handle: string; kind: MentionKind }
export interface Enriched {
  author: string | null;
  authorName: string | null;
  caption: string | null;
  postedAt: string | null;
  likeCount: number | null;
  commentCount: number | null;
  /** A URL only. Never downloaded or stored as a file. */
  thumbUrl: string | null;
  mentions: Mention[];
  hashtags: string[];
}
export type EnrichResult = { status: 'ok'; data: Enriched } | { status: 'gone' } | { status: 'blocked'; reason: string };

const RESERVED = new Set(['p', 'reel', 'reels', 'tv', 'explore', 'accounts', 'stories', 'about', 'developer', 'legal', 'direct', 'web', 'share', 'intent', 'home',
  'hashtag', 'i', 'search', 'http', 'https', 'www', 'login', 'signup', 'privacy', 'terms', 'help', 'settings', 'company', 'in', 'school', 'feed', 'embed', 'oembed', 'channel', 'c', 'user', 'watch', 'shorts', 'tag', 'discover', 'music']);

/** Lower-cased handle from "@name", "name", or a profile URL; null when it is not a plausible handle. */
export function normHandle(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim();
  const u = /^(?:https?:\/\/)?(?:[a-z]+\.)?(?:instagram|twitter|x|tiktok|youtube|linkedin|threads)\.(?:com|net)\/(?:in\/|company\/)?@?([A-Za-z0-9._-]+)/i.exec(s);
  if (u) s = u[1];
  s = s.replace(/^@/, '').replace(/[/?#].*$/, '').replace(/\.+$/, '').toLowerCase();
  if (!/^[a-z0-9._-]{2,40}$/.test(s) || RESERVED.has(s)) return null;
  return s;
}

/** @handles written in text, in order, once each. Email addresses are not handles. */
export function extractMentions(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const m of (text ?? '').matchAll(/(^|[^\w.@/])@([A-Za-z0-9._]{2,30})/g)) {
    const h = normHandle(m[2]);
    if (h && !out.includes(h)) out.push(h);
  }
  return out;
}

/** #hashtags written in text, lower-cased, once each. A bare number ("#1") is not a hashtag. */
export function extractHashtags(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const m of (text ?? '').matchAll(/(^|[^\p{L}\p{N}_&#/])#([\p{L}\p{N}_]{2,60})/gu)) {
    const t = m[2].toLowerCase();
    if (/^\d+$/.test(t) || out.includes(t)) continue;
    out.push(t);
  }
  return out;
}

const mentionsOf = (author: string | null, caption: string | null, extra: Mention[] = []): Mention[] => {
  const out: Mention[] = [];
  const add = (handle: string | null, kind: MentionKind) => {
    if (!handle || out.some((m) => m.handle === handle && m.kind === kind)) return;
    if (kind !== 'author' && handle === author) return;
    out.push({ handle, kind });
  };
  add(author, 'author');
  for (const m of extra) add(m.handle, m.kind);
  const tagged = new Set(out.map((m) => m.handle));
  for (const h of extractMentions(caption)) if (!tagged.has(h)) add(h, 'mention');
  return out;
};
const num = (s: string | null | undefined): number | null => {
  const m = (s ?? '').replace(/,/g, '').match(/([\d.]+)\s*([km])?/i);
  if (!m) return null;
  const n = Number(m[1]) * (m[2]?.toLowerCase() === 'k' ? 1000 : m[2]?.toLowerCase() === 'm' ? 1_000_000 : 1);
  return Number.isFinite(n) ? Math.round(n) : null;
};

// ---------------------------------------------------------------- Instagram

interface IgMedia {
  shortcode?: string;
  display_url?: string;
  thumbnail_src?: string;
  owner?: { username?: string; full_name?: string };
  edge_media_to_caption?: { edges?: { node?: { text?: string } }[] };
  edge_liked_by?: { count?: number };
  edge_media_preview_like?: { count?: number };
  edge_media_to_comment?: { count?: number };
  taken_at_timestamp?: number;
  coauthor_producers?: { username?: string }[];
  edge_media_to_tagged_user?: { edges?: { node?: { user?: { username?: string } } }[] };
}

function igContext(html: string): IgMedia | null {
  const m = html.match(/"contextJSON":("(?:[^"\\]|\\.)*")/);
  if (!m) return null;
  try {
    const ctx = JSON.parse(JSON.parse(m[1])) as { gql_data?: { shortcode_media?: IgMedia } };
    return ctx.gql_data?.shortcode_media ?? null;
  } catch { return null; }
}

/**
 * Reads Instagram's public `/p|reel/<code>/embed/captioned/` page: author, full caption, collaborators shown in the header, tagged users
 * when the page exposes them, likes, comments and the thumbnail URL. 'blocked' for a login wall or the client-only app shell, 'gone'
 * for a removed or private post.
 */
export function parseInstagramEmbed(html: string): EnrichResult {
  if (/<title>\s*Login\s*[•·]\s*Instagram/i.test(html) || /"loginForm"|accounts\/login\/\?next=/.test(html) && !/class="Embed"/.test(html)) return { status: 'blocked', reason: 'login wall' };
  const media = igContext(html);
  const $ = cheerio.load(html);
  const embed = $('.Embed').first();
  if (!media && !embed.length) {
    if (/EmbedIsBroken|This post is unavailable|isn.t available|Post isn't available/i.test(html)) return { status: 'gone' };
    return { status: 'blocked', reason: 'no embed content' };
  }
  const headerNames = $('.Header .UsernameText').map((_, el) => $(el).text().trim()).get().map(normHandle).filter((h): h is string => !!h);
  const author = normHandle(media?.owner?.username) ?? headerNames[0] ?? normHandle($('.CaptionUsername').first().text()) ?? null;
  // Caption: the JSON copy is complete; the HTML copy is the fallback (line breaks kept, the leading username dropped).
  let caption = media?.edge_media_to_caption?.edges?.[0]?.node?.text ?? null;
  if (!caption) {
    const c = $('.Caption').first().clone();
    c.find('.CaptionUsername, .CaptionComments').remove();
    c.find('br').replaceWith('\n');
    caption = c.text().replace(/\n{3,}/g, '\n\n').trim() || null;
  }
  const extra: Mention[] = [];
  for (const h of headerNames.slice(1)) extra.push({ handle: h, kind: 'collab' });
  for (const p of media?.coauthor_producers ?? []) { const h = normHandle(p.username); if (h) extra.push({ handle: h, kind: 'collab' }); }
  for (const e of media?.edge_media_to_tagged_user?.edges ?? []) { const h = normHandle(e.node?.user?.username); if (h) extra.push({ handle: h, kind: 'tag' }); }
  const likes = media?.edge_liked_by?.count ?? media?.edge_media_preview_like?.count ?? num($('.SocialProof').first().text().match(/[\d,.]+\s*[km]?\s+likes?/i)?.[0]);
  const thumb = media?.display_url ?? media?.thumbnail_src ?? $('img.EmbeddedMediaImage').attr('src') ?? null;
  return {
    status: 'ok',
    data: {
      author, authorName: media?.owner?.full_name?.trim() || null, caption,
      postedAt: media?.taken_at_timestamp ? new Date(media.taken_at_timestamp * 1000).toISOString() : null,
      likeCount: likes ?? null, commentCount: media?.edge_media_to_comment?.count ?? null,
      thumbUrl: thumb && /^https:\/\//.test(thumb) ? thumb : null,
      mentions: mentionsOf(author, caption, extra), hashtags: extractHashtags(caption),
    },
  };
}

/**
 * Firecrawl's markdown for an Instagram post page: "# Post by Name (@handle)" (more "(@handle)"s are collaborators), the caption, then
 * "2026-01-05 · 64 likes · 20 comments · 2 slides".
 */
export function parseInstagramMarkdown(md: string): EnrichResult {
  const lines = md.replace(/\r/g, '').split('\n');
  const head = lines.findIndex((l) => /^#\s+(?:Post|Reel|Video|Photo)s?\b.*\(@[A-Za-z0-9._]+\)/i.test(l));
  if (head < 0) return /log ?in|sign ?up/i.test(md) ? { status: 'blocked', reason: 'login wall' } : { status: 'gone' };
  const handles = [...lines[head].matchAll(/\(@([A-Za-z0-9._]+)\)/g)].map((m) => normHandle(m[1])).filter((h): h is string => !!h);
  const author = handles[0] ?? null;
  const authorName = /^#\s+\S+\s+by\s+(.+?)\s*\(@/i.exec(lines[head])?.[1]?.trim() || null;
  const statIdx = lines.findIndex((l, i) => i > head && /^\d{4}-\d{2}-\d{2}\b.*·/.test(l.trim()));
  const stat = statIdx >= 0 ? lines[statIdx] : '';
  const caption = lines.slice(head + 1, statIdx >= 0 ? statIdx : undefined).join('\n').trim() || null;
  const date = /^(\d{4}-\d{2}-\d{2})/.exec(stat.trim())?.[1];
  return {
    status: 'ok',
    data: {
      author, authorName, caption, postedAt: date ? new Date(`${date}T12:00:00Z`).toISOString() : null,
      likeCount: num(/([\d,.]+\s*[km]?)\s+likes?/i.exec(stat)?.[1]), commentCount: num(/([\d,.]+\s*[km]?)\s+comments?/i.exec(stat)?.[1]), thumbUrl: null,
      mentions: mentionsOf(author, caption, handles.slice(1).map((h) => ({ handle: h, kind: 'collab' as const }))), hashtags: extractHashtags(caption),
    },
  };
}

/** The public embed page for an Instagram post or reel URL. */
export function instagramEmbedUrl(url: string): string | null {
  const m = /instagram\.com\/(?:[^/]+\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/.exec(url);
  if (!m) return null;
  return `https://www.instagram.com/${m[1] === 'p' ? 'p' : 'reel'}/${m[2]}/embed/captioned/`;
}

// ---------------------------------------------------------------- oEmbed (X, YouTube, TikTok) and LinkedIn's public post page

interface OEmbed { author_name?: string; author_url?: string; author_unique_id?: string; title?: string; html?: string; thumbnail_url?: string }

/** X: publish.twitter.com/oembed. The tweet text is the blockquote's first paragraph. */
export function parseXOembed(j: OEmbed): EnrichResult {
  if (!j || !j.html) return { status: 'gone' };
  const author = normHandle(j.author_url ?? null);
  const $ = cheerio.load(j.html);
  const p = $('blockquote p').first();
  p.find('br').replaceWith('\n');
  const caption = p.text().trim() || null;
  const linked = p.find('a').map((_, a) => $(a).text().trim()).get().filter((t) => t.startsWith('@')).map(normHandle).filter((h): h is string => !!h);
  const dateText = $('blockquote > a').last().text().trim();
  const at = Date.parse(dateText);
  return {
    status: 'ok',
    data: {
      author, authorName: j.author_name?.trim() || null, caption, postedAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
      likeCount: null, commentCount: null, thumbUrl: null,
      mentions: mentionsOf(author, [caption, ...linked.map((h) => `@${h}`)].join(' ')), hashtags: extractHashtags(caption),
    },
  };
}

/** YouTube oEmbed gives the title, the channel and its thumbnail. */
export function parseYouTubeOembed(j: OEmbed): EnrichResult {
  if (!j || !j.title) return { status: 'gone' };
  const author = normHandle(j.author_url ?? null);
  return { status: 'ok', data: { author, authorName: j.author_name?.trim() || null, caption: j.title, postedAt: null, likeCount: null, commentCount: null,
    thumbUrl: j.thumbnail_url ?? null, mentions: mentionsOf(author, j.title), hashtags: extractHashtags(j.title) } };
}

/** TikTok oEmbed. Since late 2026 it often answers with the player only (no title or author); then there is nothing to add. */
export function parseTikTokOembed(j: OEmbed): EnrichResult {
  if (!j || (!j.title && !j.author_unique_id)) return { status: 'blocked', reason: 'oEmbed gave no caption or author' };
  const author = normHandle(j.author_unique_id ?? j.author_url ?? null);
  return { status: 'ok', data: { author, authorName: j.author_name?.trim() || null, caption: j.title ?? null, postedAt: null, likeCount: null, commentCount: null,
    thumbUrl: j.thumbnail_url ?? null, mentions: mentionsOf(author, j.title ?? null), hashtags: extractHashtags(j.title) } };
}

/** LinkedIn's public post page (no sign-in): the SocialMediaPosting JSON-LD plus the people the text links to. */
export function parseLinkedInPost(html: string, url: string): EnrichResult {
  const $ = cheerio.load(html);
  type LdPost = { image?: { url?: string } | { url?: string }[]; articleBody?: string; datePublished?: string; author?: { name?: string; url?: string }; interactionStatistic?: { interactionType?: string; userInteractionCount?: number }[]; commentCount?: number };
  const found: LdPost[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try { const j = JSON.parse($(el).text()); if (j['@type'] === 'SocialMediaPosting' || j['@type'] === 'DiscussionForumPosting') found.push(j); } catch { /* not JSON */ }
  });
  const post: LdPost | undefined = found[0];
  if (!post) return /authwall|login\?session_redirect|signup\/cold-join/.test(html) && !/main-feed-activity-card/.test(html) ? { status: 'blocked', reason: 'auth wall' } : { status: 'gone' };
  const p = post;
  const author = normHandle(p.author?.url ?? null) ?? normHandle(/linkedin\.com\/posts\/([^_/]+)/.exec(url)?.[1]);
  const body = $('[data-test-id="main-feed-activity-card__commentary"]').first();
  const people = body.find('a[href*="linkedin.com/in/"], a[href*="linkedin.com/company/"]').map((_, a) => normHandle($(a).attr('href'))).get().filter((h): h is string => !!h);
  const caption = p.articleBody?.trim() || body.text().trim() || null;
  const likes = (p.interactionStatistic ?? []).find((s) => /LikeAction/.test(s.interactionType ?? ''))?.userInteractionCount ?? null;
  return {
    status: 'ok',
    data: { author, authorName: p.author?.name?.trim() || null, caption, postedAt: p.datePublished && Number.isFinite(Date.parse(p.datePublished)) ? new Date(p.datePublished).toISOString() : null,
      likeCount: likes, commentCount: p.commentCount ?? null, thumbUrl: (Array.isArray(p.image) ? p.image[0]?.url : p.image?.url) ?? null,
      mentions: mentionsOf(author, caption, people.map((h) => ({ handle: h, kind: 'mention' as const }))), hashtags: extractHashtags(caption) },
  };
}

// ---------------------------------------------------------------- handles linked from a person's own pages

export type SocialPlatform = 'instagram' | 'x' | 'tiktok' | 'linkedin' | 'youtube';
/** Social profile handles linked from one page (a Devpost profile, a GitHub profile JSON, a personal site). */
export function handlesInPage(html: string): { platform: SocialPlatform; handle: string }[] {
  const out: { platform: SocialPlatform; handle: string }[] = [];
  const add = (platform: SocialPlatform, raw: string) => {
    const h = normHandle(raw);
    if (h && !out.some((o) => o.platform === platform && o.handle === h)) out.push({ platform, handle: h });
  };
  const text = html.replace(/\\\//g, '/');
  for (const m of text.matchAll(/(?:https?:)?\/\/(?:www\.)?instagram\.com\/([A-Za-z0-9._]{2,30})(?=[/"'?#\s<]|$)/g)) add('instagram', m[1]);
  for (const m of text.matchAll(/(?:https?:)?\/\/(?:www\.|mobile\.)?(?:twitter|x)\.com\/(?:#!\/)?([A-Za-z0-9_]{2,15})(?=[/"'?#\s<]|$)/g)) add('x', m[1]);
  for (const m of text.matchAll(/"twitter_username"\s*:\s*"([A-Za-z0-9_]{2,15})"/g)) add('x', m[1]);
  for (const m of text.matchAll(/(?:https?:)?\/\/(?:www\.)?tiktok\.com\/@([A-Za-z0-9._]{2,30})/g)) add('tiktok', m[1]);
  for (const m of text.matchAll(/(?:https?:)?\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([A-Za-z0-9_-]{2,100})/g)) add('linkedin', m[1]);
  for (const m of text.matchAll(/(?:https?:)?\/\/(?:www\.)?youtube\.com\/@([A-Za-z0-9._-]{2,40})/g)) add('youtube', m[1]);
  return out;
}

// ---------------------------------------------------------------- handle -> person

export interface HandleCandidate {
  personId: string;
  name: string;
  hidden: boolean;
  devpost: string | null;
  github: string | null;
  instagram: string | null;
  x: string | null;
  /** Handles found on the person's own Devpost / GitHub / personal-site / Linktree pages, with the page they came from. */
  linked: { platform: SocialPlatform; handle: string; source: string }[];
}
export interface HandleMatch { personId: string; confidence: number; evidence: string }

const words = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
/** The display name on a post names this person: every word of their name (at least two) appears in it. */
export function displayNameMatches(display: string | null | undefined, name: string): boolean {
  if (!display) return false;
  const want = words(name), have = new Set(words(display));
  return want.length >= 2 && want.every((w) => have.has(w));
}

/**
 * Who a handle belongs to, from evidence only, never from a name alone:
 *  - 0.9  the handle is the person's own profile field (taken from their own public profile links);
 *  - 0.85 the handle is linked from the person's Devpost / GitHub / personal site / Linktree page;
 *  - 0.7  their Devpost or GitHub username is the same as the handle AND the post's display name matches their name.
 * Hidden people are never matched. Two different people with equally strong evidence is a tie: no match.
 */
export function matchHandle(platform: string, handle: string, displayName: string | null, cands: HandleCandidate[]): HandleMatch | null {
  const h = normHandle(handle);
  if (!h) return null;
  const hits: HandleMatch[] = [];
  for (const c of cands) {
    if (c.hidden) continue;
    const field = platform === 'instagram' ? c.instagram : platform === 'x' ? c.x : null;
    if (field && normHandle(field) === h) { hits.push({ personId: c.personId, confidence: 0.9, evidence: `@${h} is on their own public profile` }); continue; }
    const l = c.linked.find((x) => x.platform === platform && x.handle === h);
    if (l) { hits.push({ personId: c.personId, confidence: 0.85, evidence: `@${h} is linked from ${l.source}` }); continue; }
    const same = [c.devpost, c.github].some((u) => u && u.toLowerCase() === h);
    if (same && displayNameMatches(displayName, c.name)) hits.push({ personId: c.personId, confidence: 0.7, evidence: `Same username on ${c.devpost?.toLowerCase() === h ? 'Devpost' : 'GitHub'} and the post shows the name "${displayName}"` });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => b.confidence - a.confidence);
  const top = hits.filter((x) => x.confidence === hits[0].confidence);
  if (new Set(top.map((x) => x.personId)).size > 1) return null;
  return top[0];
}

// ---------------------------------------------------------------- presence

export const POST_PRESENCE = /^(?:Posted from|Tagged in a post from|Mentioned in a post from) /;
/** An "attended" edge that comes from a public post. It shows someone was in a big room; it never makes two people "know" each other. */
export const isPostPresence = (e: { evidence: string }) => POST_PRESENCE.test(e.evidence);
/** Presence evidence and confidence for one linked handle in a post (the link's confidence scaled by how direct the tie is). */
export function presenceOf(kind: MentionKind, linkConfidence: number, eventName: string): { evidence: string; confidence: number } {
  const f = kind === 'author' || kind === 'collab' ? 0.85 : kind === 'tag' ? 0.8 : 0.7;
  const verb = kind === 'author' || kind === 'collab' ? 'Posted from' : kind === 'tag' ? 'Tagged in a post from' : 'Mentioned in a post from';
  return { evidence: `${verb} ${eventName}`, confidence: Math.round(linkConfidence * f * 100) / 100 };
}
