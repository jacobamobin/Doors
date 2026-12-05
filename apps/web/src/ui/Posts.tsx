'use client';
/**
 * What people are posting from an event: a strip of tiles (three in view) and a lightbox that loads
 * the platform's own embed only when opened. Only Instagram, YouTube and TikTok embed reliably; every
 * other post (LinkedIn, X) opens as a caption card: the event's cover, the platform, the author, the
 * whole caption and the link. An embed that has not loaded after a few seconds becomes that card
 * too, never an empty frame.
 */
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { fetchPersonPosts, postsKey, useCity, type Platform, type Post, type PostsBy } from '@/state/city';
import { useRooms } from '@/state/store';
import { openPerson } from './openPerson';

const NAME: Record<Platform, string> = { instagram: 'Instagram', x: 'X', tiktok: 'TikTok', linkedin: 'LinkedIn', youtube: 'YouTube' };
/** platforms whose embed loads reliably in a frame */
const EMBEDS: ReadonlySet<Platform> = new Set(['instagram', 'youtube', 'tiktok']);
const embeddable = (p: Post) => !!p.embedUrl && EMBEDS.has(p.platform);

export function PlatformIcon({ p, size = 14 }: { p: Platform; size?: number }) {
  const s = { width: size, height: size };
  switch (p) {
    case 'instagram':
      return <svg {...s} viewBox="0 0 16 16" fill="none" aria-hidden><rect x="2" y="2" width="12" height="12" rx="3.6" stroke="currentColor" strokeWidth="1.4" /><circle cx="8" cy="8" r="2.8" stroke="currentColor" strokeWidth="1.4" /><circle cx="11.6" cy="4.5" r="0.9" fill="currentColor" /></svg>;
    case 'x':
      return <svg {...s} viewBox="0 0 16 16" fill="none" aria-hidden><path d="M3 3l10 10M13 3 3 13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>;
    case 'tiktok':
      return <svg {...s} viewBox="0 0 16 16" fill="none" aria-hidden><path d="M9.5 2v8.2a2.6 2.6 0 1 1-2.6-2.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /><path d="M9.5 2c.4 1.9 1.7 3 3.5 3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>;
    case 'linkedin':
      return <svg {...s} viewBox="0 0 16 16" fill="none" aria-hidden><rect x="2" y="2" width="12" height="12" rx="2.4" stroke="currentColor" strokeWidth="1.4" /><path d="M5.2 7v4M5.2 5v.01M8 11V7m0 1.6c0-1 .8-1.6 1.6-1.6S11 7.6 11 8.6V11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>;
    case 'youtube':
      return <svg {...s} viewBox="0 0 16 16" fill="none" aria-hidden><rect x="1.8" y="3.5" width="12.4" height="9" rx="2.6" stroke="currentColor" strokeWidth="1.4" /><path d="M6.8 6.2v3.6L9.8 8z" fill="currentColor" /></svg>;
  }
}

/* ---------- lightbox state ---------- */
interface LightboxState {
  posts: Post[];
  i: number;
  /** the event's cover image, the hero of a caption card */
  cover: string | null;
  open(posts: Post[], i: number, cover?: string | null): void;
  close(): void;
  step(d: number): void;
}
export const useLightbox = create<LightboxState>((set, get) => ({
  posts: [],
  i: -1,
  cover: null,
  open: (posts, i, cover = null) => set({ posts, i, cover }),
  close: () => set({ i: -1 }),
  step: (d) => { const { posts, i } = get(); if (posts.length) set({ i: (i + d + posts.length) % posts.length }); },
}));

/** The accounts tagged in a post, without its author: the ones we can name (linked people first). */
export function tagged(p: Post) {
  const out: { handle: string; personId: string | null; name: string | null }[] = [];
  const seen = new Set<string>();
  const author = (p.author ?? '').replace(/^@/, '').toLowerCase();
  // the API lists the author first: that account is the post's own, not someone tagged in it
  const list = Array.isArray(p.mentions) ? p.mentions : [];
  for (const [i, m] of list.entries()) {
    if (!m || typeof m.handle !== 'string' || (!m.handle.replace(/^@/, '').trim() && !m.name)) continue;
    if (i === 0 && p.author) continue;
    const key = m.personId ?? m.handle.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if ((p.personId && m.personId === p.personId) || m.handle.replace(/^@/, '').toLowerCase() === author || (m.name && m.name.toLowerCase() === author)) continue;
    out.push(m);
  }
  return out.sort((x, y) => Number(!!y.personId) - Number(!!x.personId));
}
const label = (m: { handle: string; name: string | null }) => m.name ?? `@${m.handle.replace(/^@/, '')}`;

/** Someone tagged in a post: opens the person (on the map, or asks about them). Only named or linked
 *  accounts are buttons; a bare handle is just text. */
export function TagChip({ m, small = false }: { m: { handle: string; personId: string | null; name: string | null }; small?: boolean }) {
  const inGraph = useRooms((s) => !!m.personId && !!s.graph?.people[m.personId]);
  if (!m.personId && !m.name) return <span className={`ptchip plain ${small ? 'sm' : ''}`}>{label(m)}</span>;
  const name = label(m);
  return (
    <button className={`ptchip ${inGraph ? 'in' : ''} ${small ? 'sm' : ''}`} title={inGraph ? `Show ${name} on the map` : `Ask about ${name}`}
      onClick={(ev) => { ev.stopPropagation(); openPerson({ personId: m.personId, name }, `Show me posts with ${name}`); }}>
      {name}
    </button>
  );
}

function Tile({ p, onOpen, showEvent }: { p: Post; onOpen: () => void; showEvent: boolean }) {
  const [thumb, setThumb] = useState(!!p.thumbUrl);
  useEffect(() => setThumb(!!p.thumbUrl), [p.thumbUrl]);
  const tags = tagged(p).filter((m) => m.personId || m.name);
  const by = showEvent && p.eventName ? p.eventName : p.author ?? NAME[p.platform];
  // no preview (Instagram never has one): a designed text tile, the platform's mark and the tags
  const hash = !thumb && !tags.length ? (Array.isArray(p.hashtags) ? p.hashtags : []).filter((h) => typeof h === 'string' && h).slice(0, 3) : [];
  return (
    <div role="listitem" className={`ptile ${p.kind === 'reel' || p.kind === 'video' ? 'tall' : ''} ${thumb ? 'thumb' : `text p-${p.platform}`}`}>
      {thumb && p.thumbUrl && <img className="pt-img" src={p.thumbUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setThumb(false)} />}
      <button className="pt-open" onClick={onOpen} title={p.caption ?? p.url} aria-label={`Open the ${NAME[p.platform]} post${p.author ? ` by ${p.author}` : ''}`} />
      <span className="pt-hd">{thumb ? <PlatformIcon p={p.platform} /> : <span className="pt-mark"><PlatformIcon p={p.platform} size={12} /></span>}{p.kind === 'reel' ? <em>Reel</em> : p.kind === 'video' ? <em>Video</em> : null}</span>
      <span className="pt-cap">{p.caption?.replace(/(^|\s)#\w+/g, ' ').replace(/\s+/g, ' ').trim() || p.caption || 'Open the post'}</span>
      {hash.length > 0 && <span className="pt-hash">{hash.map((h) => `#${h.replace(/^#/, '')}`).join(' ')}</span>}
      {tags.length > 0 && (
        <span className="pt-tags">
          <TagChip m={tags[0]} small />
          {tags.length > 1 && <small>+{tags.length - 1}</small>}
        </span>
      )}
      <span className="pt-by">{by}</span>
    </div>
  );
}

/** A row of post tiles: three in view, the rest a scroll away. `showEvent` puts the event under each
 *  tile instead of the author (a person's posts span events). */
export function PostStrip({ posts, cover = null, showEvent = false }: { posts: Post[]; cover?: string | null; showEvent?: boolean }) {
  const open = useLightbox((s) => s.open);
  return (
    <div className="pstrip" role="list">
      {posts.map((p, i) => <Tile key={p.url} p={p} showEvent={showEvent} onOpen={() => open(posts, i, cover)} />)}
    </div>
  );
}

const BY: [PostsBy, string][] = [['all', 'All'], ['organisers', 'Organisers'], ['people', 'People']];

/** The "Posts" section of an event card: loads on mount, shimmer while it does. With `filter`, a
 *  switch between everyone's posts, the organisers' own and everyone else's. */
export function PostsSection({ eventId, count, cover = null, filter = false }: { eventId: string; count: number; cover?: string | null; filter?: boolean }) {
  const [by, setBy] = useState<PostsBy>('all');
  useEffect(() => setBy('all'), [eventId]);
  const entry = useCity((s) => s.posts[postsKey(eventId, by)]);
  const loadPosts = useCity((s) => s.loadPosts);
  useEffect(() => { if (count > 0) void loadPosts(eventId, by); }, [eventId, count, by, loadPosts]);
  if (count <= 0) return null;
  const status = entry?.status ?? 'loading';
  const who = by === 'organisers' ? ' from the organisers' : by === 'people' ? ' from attendees' : '';
  return (
    <div className="posts">
      <div className="sect posts-hd">
        <span>Posts · {entry?.status === 'ready' ? entry.posts.length : by === 'all' ? count : '…'}</span>
        {filter && (
          <span className="pby" role="radiogroup" aria-label="Whose posts">
            {BY.map(([k, l]) => <button key={k} role="radio" aria-checked={by === k} className={by === k ? 'on' : ''} onClick={() => setBy(k)}>{l}</button>)}
          </span>
        )}
      </div>
      {status === 'loading' && (
        <div className="pstrip">{[0, 1, 2].map((i) => <span key={i} className="ptile skel" />)}</div>
      )}
      {status === 'ready' && entry.posts.length > 0 && <PostStrip posts={entry.posts} cover={cover} />}
      {status === 'ready' && entry.posts.length === 0 && <div className="sub">No public posts found{who} yet.</div>}
      {status === 'error' && <div className="sub">Posts could not be loaded right now.</div>}
    </div>
  );
}

const personCache = new Map<string, Post[]>();
/** A person's posts, authored or tagged, across events; nothing at all when they have none. */
export function PersonPosts({ personId }: { personId: string }) {
  const [posts, setPosts] = useState<Post[] | null>(() => personCache.get(personId) ?? null);
  useEffect(() => {
    const hit = personCache.get(personId);
    setPosts(hit ?? null);
    if (hit) return;
    let live = true;
    fetchPersonPosts(personId).then((r) => { personCache.set(personId, r); if (live) setPosts(r); }, () => { if (live) setPosts([]); });
    return () => { live = false; };
  }, [personId]);
  if (!posts?.length) return null;
  return (
    <div className="posts">
      <div className="sect">Posts · {posts.length}</div>
      <PostStrip posts={posts} showEvent />
    </div>
  );
}

/** An event's cover across the top of its card; gone quietly if the image will not load. */
export function CoverHero({ src }: { src: string | null | undefined }) {
  const [ok, setOk] = useState(true);
  useEffect(() => setOk(true), [src]);
  if (!src || !ok) return null;
  return <img className="cc-hero" src={src} alt="" onError={() => setOk(false)} />;
}

/** A post that cannot (or did not) embed: designed, not a blank frame. */
function CaptionCard({ post, cover }: { post: Post; cover: string | null }) {
  const [hero, setHero] = useState(!!cover);
  useEffect(() => setHero(!!cover), [cover]);
  return (
    <div className="lb-card">
      {hero && cover && <img className="lb-hero" src={cover} alt="" onError={() => setHero(false)} />}
      <div className="lb-card-bd">
        <span className={`lb-mark p-${post.platform}`}><PlatformIcon p={post.platform} size={16} />{NAME[post.platform]}{post.kind === 'reel' ? ' reel' : post.kind === 'video' ? ' video' : ''}</span>
        <div className="lb-by">
          <b>{post.author ?? `A ${NAME[post.platform]} post`}</b>
          {post.postedAt && <small>{new Date(post.postedAt).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' })}</small>}
        </div>
        <p className="lb-cap">{post.caption?.trim() || 'This post has no caption we could read. It is one click away.'}</p>
        <a className="btn accent" href={post.url} target="_blank" rel="noreferrer">Open on {NAME[post.platform]} ↗</a>
      </div>
    </div>
  );
}

function Embed({ post, cover }: { post: Post; cover: string | null }) {
  const can = embeddable(post);
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>(can ? 'loading' : 'failed');
  useEffect(() => {
    setState(can ? 'loading' : 'failed');
    if (!can) return;
    const t = setTimeout(() => setState((s) => (s === 'loading' ? 'failed' : s)), 6000);
    return () => clearTimeout(t);
  }, [post.embedUrl, can]);
  if (state === 'failed') return <CaptionCard post={post} cover={cover} />;
  const tall = post.platform === 'instagram' || post.platform === 'tiktok' || post.kind === 'reel';
  return (
    <div className={`lb-frame ${tall ? 'tall' : 'wide'} ${state}`}>
      <iframe key={post.embedUrl} src={post.embedUrl!} title={`${NAME[post.platform]} post${post.author ? ` by ${post.author}` : ''}`} allow="autoplay; encrypted-media; picture-in-picture; clipboard-write" allowFullScreen loading="eager" referrerPolicy="strict-origin-when-cross-origin" onLoad={() => setState('ok')} />
      {state === 'loading' && <div className="lb-wait"><span className="skel" /><small>Loading the post from {NAME[post.platform]}…</small></div>}
    </div>
  );
}

export function Lightbox() {
  const { posts, i, close, step, cover } = useLightbox();
  const post = i >= 0 ? posts[i] : null;
  const last = useRef<Post | null>(null);
  const body = useRef<HTMLDivElement>(null);
  if (post) last.current = post;
  const open = !!post;
  // the keys only reach this page while it has focus: hold it on the dialog, and take it back from
  // an embed's frame once a click inside it (play, mute) has landed
  useEffect(() => {
    if (!open) return;
    body.current?.focus({ preventScroll: true });
    const back = () => setTimeout(() => { if (document.activeElement instanceof HTMLIFrameElement) body.current?.focus({ preventScroll: true }); }, 0);
    window.addEventListener('blur', back);
    return () => window.removeEventListener('blur', back);
  }, [open]);
  useEffect(() => {
    if (!post) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); step(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); step(-1); }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [post, close, step]);
  const p = post ?? last.current;
  return (
    <div className={`lightbox ${post ? 'on' : ''}`} onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }} aria-hidden={!post}>
      {p && (
        <div className="lb-body" role="dialog" aria-label="Post" tabIndex={-1} ref={body}>
          {post && <Embed post={p} cover={cover} />}
          <div className="lb-bar">
            <span className="lb-who"><PlatformIcon p={p.platform} />{p.author ?? NAME[p.platform]}</span>
            {typeof p.likeCount === 'number' && p.likeCount > 0 && <span className="lb-likes" title="Likes">♥ {p.likeCount.toLocaleString('en-CA')}</span>}
            <span className="lb-n">{posts.length > 1 ? `${i + 1} of ${posts.length}` : ''}</span>
            {/* a caption card carries its own link */}
            {embeddable(p) && <a className="btn xs" href={p.url} target="_blank" rel="noreferrer">Open on {NAME[p.platform]} ↗</a>}
          </div>
          <PostMeta p={p} />
          {posts.length > 1 && <button className="lb-nav prev" aria-label="Previous post" onClick={() => step(-1)}><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M10 3 5 8l5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></button>}
          {posts.length > 1 && <button className="lb-nav next" aria-label="Next post" onClick={() => step(1)}><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></button>}
          <button className="lb-x" aria-label="Close" onClick={close}><svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></button>
        </div>
      )}
    </div>
  );
}

/** Under the post: the event (for a person's posts), who is tagged, and the hashtags. */
function PostMeta({ p }: { p: Post }) {
  const tags = tagged(p);
  const hash = (Array.isArray(p.hashtags) ? p.hashtags : []).filter((h) => typeof h === 'string' && h).slice(0, 6);
  if (!tags.length && !hash.length && !p.eventName) return null;
  return (
    <div className="lb-meta">
      {p.eventName && <span className="lb-ev">At {p.eventName}</span>}
      {tags.length > 0 && <span className="lb-tags"><small>With</small>{tags.slice(0, 8).map((m) => <TagChip key={m.personId ?? m.handle} m={m} />)}{tags.length > 8 && <small>+{tags.length - 8}</small>}</span>}
      {hash.length > 0 && <span className="lb-hash">{hash.map((h) => `#${h.replace(/^#/, '')}`).join(' ')}</span>}
    </div>
  );
}
