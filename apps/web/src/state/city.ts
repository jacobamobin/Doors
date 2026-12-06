'use client';
/**
 * The city layer: every Toronto tech event (the past year and what is coming up), for the map layer,
 * the calendar and the event card. On by default; `?city=0` turns the map layer off.
 *
 * Contract (served by the data side):
 *   GET /api/city/events?from&to&q&sessionId -> { events: CityEvent[] }
 *   GET /api/events/:id/posts?by=all|organisers|people -> { posts: Post[] }
 *   GET /api/people/:id/posts?limit=30      -> { posts: Post[] }   (each with eventId and eventName)
 * With `?cityfix=1` both are served by `dev/cityFixture.ts` instead.
 */
import { afterChunk } from '@/state/chunk';
import { create } from 'zustand';
import { useRooms } from './store';
import { openView, viewClock } from './view';

export interface CityEvent {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string | null;
  lat: number | null;
  lng: number | null;
  placeName: string | null;
  url: string;
  source: 'luma' | 'devpost';
  hosts: { name: string; url: string | null }[];
  attendeeCount: number | null;
  countLabel?: 'registered' | 'going';
  tags: string[];
  postCount: number;
  mine: boolean;
  /** the event's cover image, when the listing has one */
  coverUrl?: string | null;
  /** a date-only listing */
  allDay?: boolean;
  /** where it is when not in Toronto (e.g. "Waterloo"); null in the city */
  area?: string | null;
  hackathon?: boolean;
  /** the listing's own words, when the API sends them */
  description?: string | null;
  /** a hackathon's Devpost projects and judges, when the ingest has them (details: /api/events/:id/details) */
  projectCount?: number;
  judgeCount?: number;
  /** the listing's category, when the API sends one (e.g. "tech", "arts", "sports") */
  category?: string | null;
  /** "You're registered", "On now · you're registered" or "You were there", for your own events */
  mineLabel?: string | null;
}

export type Platform = 'instagram' | 'x' | 'tiktok' | 'linkedin' | 'youtube';
export interface Post {
  url: string;
  embedUrl: string | null;
  platform: Platform;
  author: string | null;
  personId: string | null;
  caption: string | null;
  postedAt: string | null;
  kind: 'reel' | 'post' | 'video';
  /** accounts in the post, author first; `personId` only when the handle is linked to a person by evidence */
  mentions?: { handle: string; personId: string | null; name: string | null }[];
  hashtags?: string[];
  /** the platform's own thumbnail (hotlinked, may expire) */
  thumbUrl?: string | null;
  likeCount?: number | null;
  /** on a person's posts, which span events */
  eventId?: string;
  eventName?: string;
}
/** whose posts from an event: everyone, the event's own accounts and hosts, or everyone else */
export type PostsBy = 'all' | 'organisers' | 'people';
/** the key of an event's posts in the store */
export const postsKey = (eventId: string, by: PostsBy = 'all') => (by === 'all' ? eventId : `${eventId}|${by}`);

export type CityKind = 'hackathon' | 'meetup' | 'workshop' | 'other';
/** A rough kind from tags and name, for the filter chips. */
export function kindOf(e: Pick<CityEvent, 'name' | 'tags' | 'hackathon'>): CityKind {
  if (e.hackathon || e.tags.includes('hackathon')) return 'hackathon';
  if (e.tags.includes('meetup')) return 'meetup';
  const s = `${e.tags.join(' ')} ${e.name}`.toLowerCase();
  if (/hack(athon|\b)|hacks\b|datathon|buildathon|game jam/.test(s)) return 'hackathon';
  if (/workshop|bootcamp|course|class|tutorial|office hours/.test(s)) return 'workshop';
  if (/meetup|mixer|social|networking|night|drinks|demo day|talk|panel|summit|conference|founders/.test(s)) return 'meetup';
  return 'other';
}

/** What the layer shows: hackathons only (the default), every tech event, or everything. */
export type CityLayerFilter = 'hackathons' | 'tech' | 'all';
const TECH = /\b(ai|ml|tech|startup|founder|developer|dev|code|coding|data|web3|crypto|blockchain|product|design|ux|security|cyber|cloud|robotics|hardware|software|engineering|python|javascript|react|llm|gpt|saas|vc|venture|hack)/i;
/** How many events each filter puts on the map (venues with coordinates inside the GTA box). */
export function layerCounts(events: CityEvent[]): Record<CityLayerFilter, number> {
  const out = { hackathons: 0, tech: 0, all: 0 };
  const [w, so, e, n] = GTA_BBOX;
  for (const ev of events) {
    if (ev.lat == null || ev.lng == null || ev.lat < so || ev.lat > n || ev.lng < w || ev.lng > e) continue;
    out.all++;
    if (inLayer(ev, 'tech')) out.tech++;
    if (inLayer(ev, 'hackathons')) out.hackathons++;
  }
  return out;
}

export function inLayer(e: CityEvent, f: CityLayerFilter): boolean {
  if (f === 'all') return true;
  if (f === 'hackathons') return kindOf(e) === 'hackathon';
  if (e.category) return /tech|hackathon/i.test(e.category);
  return kindOf(e) === 'hackathon' || e.source === 'devpost' || TECH.test(`${e.tags.join(' ')} ${e.name}`);
}

const DAY = 86400e3;
const param = (k: string) => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has(k);
export const cityFixture = () => param('cityfix');

function setParam(k: string, on: boolean) {
  if (typeof window === 'undefined') return;
  const u = new URL(window.location.href);
  // the layer is on by default: only "off" is written to the address
  if (on) u.searchParams.delete(k);
  else u.searchParams.set(k, '0');
  window.history.replaceState(window.history.state, '', u);
}

type Status = 'idle' | 'loading' | 'ready' | 'error';

export interface CityState {
  /** the map layer */
  on: boolean;
  /** the calendar panel */
  calendar: boolean;
  events: CityEvent[];
  status: Status;
  /** which events the layer shows */
  filter: CityLayerFilter;
  setFilter(f: CityLayerFilter): void;
  /** the city event whose card is open */
  open: CityEvent | null;
  hovered: string | null;
  posts: Record<string, { status: Status; posts: Post[] }>;
  /** event urls added to the map from a city card this session (normalised, see urlKey) */
  added: Record<string, true>;
  markAdded(url: string): void;
  setOn(on: boolean): void;
  setCalendar(on: boolean): void;
  load(force?: boolean): Promise<void>;
  /** the city view's visible area: fetched when nothing loaded so far covers it */
  setViewport(b: BBox): void;
  /** every kind of event over the whole GTA, in the background (for the filter chips' counts) */
  loadAll(): Promise<void>;
  /** events matching `q` from the server (the calendar search); resolves to the list */
  search(q: string): Promise<CityEvent[]>;
  openEvent(e: CityEvent | null): void;
  hover(id: string | null): void;
  loadPosts(eventId: string, by?: PostsBy): Promise<void>;
}

/** west, south, east, north */
export type BBox = [number, number, number, number];
/** The whole GTA and the towns at its edge (the opening frame of the city view). */
export const GTA_BBOX: BBox = [-80.6, 43.0, -78.3, 44.5];
const LIMIT = 1500;
/** The API's `category` for a layer filter ('' is everything). */
export function categoryFor(f: CityLayerFilter): string {
  return f === 'hackathons' ? 'hackathon' : f === 'tech' ? 'hackathon,tech,ai,ml,startup,founders,data,developer,web,web3,design,security,robotics,hardware,product' : '';
}

async function fetchEvents(q = '', bbox: BBox = GTA_BBOX, category = ''): Promise<CityEvent[]> {
  const now = Date.now();
  const from = new Date(now - 366 * DAY).toISOString(), to = new Date(now + 200 * DAY).toISOString();
  if (cityFixture()) {
    const { cityEvents } = await import('@/dev/cityFixture');
    const all = cityEvents(now);
    const t = q.trim().toLowerCase();
    return t ? all.filter((e) => `${e.name} ${e.placeName ?? ''} ${e.tags.join(' ')} ${e.hosts.map((h) => h.name).join(' ')}`.toLowerCase().includes(t)) : all;
  }
  const sid = useRooms.getState().sessionId;
  const u = new URLSearchParams({ from, to });
  if (q.trim()) u.set('q', q.trim());
  // by area and kind; events with no venue always come back, so the calendar can list them
  u.set('bbox', bbox.map((v) => v.toFixed(4)).join(','));
  if (category) u.set('category', category);
  u.set('limit', String(LIMIT));
  if (sid) u.set('sessionId', sid);
  await afterChunk(); // the world's chunk first
  const res = await fetch(`/api/city/events?${u}`);
  if (!res.ok) throw new Error(`city events ${res.status}`);
  const body = (await res.json()) as { events?: CityEvent[] };
  // an event with no date cannot stand on the map or the calendar
  return (body.events ?? []).filter((e) => typeof e.startsAt === 'string' && Number.isFinite(Date.parse(e.startsAt))).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export async function fetchPosts(eventId: string, by: PostsBy = 'all'): Promise<Post[]> {
  if (cityFixture()) {
    const { postsFor } = await import('@/dev/cityFixture');
    return postsFor(eventId).filter((_p, i) => by === 'all' || (by === 'organisers') === (i % 3 === 0));
  }
  await afterChunk();
  const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/posts${by === 'all' ? '' : `?by=${by}`}`);
  if (!res.ok) throw new Error(`posts ${res.status}`);
  const body = (await res.json()) as { posts?: Post[] };
  return body.posts ?? [];
}

/** A person's posts across events, newest first ([] when there are none or the person is unknown). */
export async function fetchPersonPosts(personId: string, limit = 30): Promise<Post[]> {
  await afterChunk();
  const res = await fetch(`/api/people/${encodeURIComponent(personId)}/posts?limit=${limit}`);
  if (res.status === 404 || res.status === 400) return [];
  if (!res.ok) throw new Error(`person posts ${res.status}`);
  const body = (await res.json()) as { posts?: Post[] };
  return (body.posts ?? []).filter((p) => p && typeof p.url === 'string');
}

/** Areas already fetched, by category: a view inside one (that was not cut at the limit) needs nothing. */
const loaded: { cat: string; b: BBox; full: boolean }[] = [];
let view: BBox | null = null;
let viewTimer: ReturnType<typeof setTimeout> | null = null;
const inside = (a: BBox, b: BBox) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];
const area = (b: BBox) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const pending = new Map<string, Promise<void>>();
/** Fetch the events in `b` of category `cat` unless they are already here; merged by id. */
async function need(b: BBox, cat: string, strict = false): Promise<void> {
  // everything ('') covers any category; a result cut at the limit only covers views much like it
  const covered = loaded.some((l) => (l.cat === cat || l.cat === '') && inside(b, l.b) && (l.full || area(l.b) <= area(b) * 4));
  if (covered) return;
  const key = `${cat}|${b.join(',')}`;
  const p = pending.get(key) ?? (async () => {
    try {
      const got = await fetchEvents('', b, cat);
      loaded.push({ cat, b, full: got.length < LIMIT });
      const byId = new Map(useCity.getState().events.map((e) => [e.id, e] as const));
      let changed = false;
      for (const e of got) { const o = byId.get(e.id); if (!o || o !== e) { byId.set(e.id, e); changed = true; } }
      if (changed) useCity.setState({ events: [...byId.values()].sort((x, y) => x.startsAt.localeCompare(y.startsAt)) });
    } catch (e) {
      if (strict) throw e;
      console.warn('city events (area) unavailable', e);
    } finally { pending.delete(key); }
  })();
  pending.set(key, p);
  return p;
}

export const useCity = create<CityState>((set, get) => ({
  on: typeof window === 'undefined' || new URLSearchParams(window.location.search).get('city') !== '0',
  calendar: false,
  filter: 'hackathons',
  setFilter(filter) { set({ filter }); void need(view ?? GTA_BBOX, categoryFor(filter)); },
  events: [],
  status: 'idle',
  open: null,
  hovered: null,
  posts: {},
  added: {},
  markAdded(url) {
    set((s) => ({ added: { ...s.added, [urlKey(url)]: true } }));
  },
  setOn(on) {
    set({ on, ...(on ? {} : { open: null }) });
    // without the layer the map is back at now
    if (!on && useRooms.getState().timeCursor != null) useRooms.getState().setTime(null);
    setParam('city', on);
    if (on) void get().load();
  },
  setCalendar(calendar) {
    set({ calendar });
    if (calendar) void get().load().then(() => need(GTA_BBOX, ''));
  },
  async load(force = false) {
    const s = get();
    if (!force && (s.status === 'loading' || s.status === 'ready')) return;
    set({ status: 'loading' });
    try {
      if (force) loaded.length = 0;
      await need(GTA_BBOX, categoryFor(get().filter), true);
      // the calendar lists every kind
      if (get().calendar) await need(GTA_BBOX, '');
      set({ status: 'ready' });
    } catch (e) {
      console.warn('city events unavailable', e);
      set({ status: 'error' });
    }
  },
  loadAll() { return need(GTA_BBOX, ''); },
  setViewport(b) {
    view = b;
    if (viewTimer) clearTimeout(viewTimer);
    viewTimer = setTimeout(() => { if (get().status === 'ready') void need(b, categoryFor(get().filter)); }, 350);
  },
  async search(q) {
    if (!q.trim()) return get().events;
    try { return await fetchEvents(q); } catch { return []; }
  },
  openEvent(e) {
    if (e) viewClock.at = Date.now();
    set({ open: e });
    if (e) {
      // the city card and the room card never stack
      if (useRooms.getState().selected) useRooms.getState().select(null);
      if (e.postCount > 0) void get().loadPosts(e.id);
    }
  },
  hover(id) {
    if (get().hovered !== id) set({ hovered: id });
  },
  async loadPosts(eventId, by = 'all') {
    const k = postsKey(eventId, by);
    const cur = get().posts[k];
    if (cur && (cur.status === 'loading' || cur.status === 'ready')) return;
    set((s) => ({ posts: { ...s.posts, [k]: { status: 'loading', posts: [] } } }));
    try {
      const posts = (await fetchPosts(eventId, by)).slice(0, 30);
      set((s) => ({ posts: { ...s.posts, [k]: { status: 'ready', posts } } }));
    } catch {
      set((s) => ({ posts: { ...s.posts, [k]: { status: 'error', posts: [] } } }));
    }
  },
}));

export const city = () => useCity.getState();

/** A listing with only a date arrives as midnight: such an event is "All day", never "12:00 a.m.". */
export function isAllDay(e: { startsAt: string; endsAt: string | null; allDay?: boolean }): boolean {
  if (e.allDay) return true;
  const s = new Date(e.startsAt);
  if (s.getHours() !== 0 || s.getMinutes() !== 0) return false;
  if (!e.endsAt) return true;
  const en = new Date(e.endsAt);
  return (en.getHours() === 0 && en.getMinutes() === 0) || (en.getHours() === 23 && en.getMinutes() === 59);
}
/** The start time to show, or "All day". */
export function timeOf(e: { startsAt: string; endsAt: string | null; allDay?: boolean }): string {
  return isAllDay(e) ? 'All day' : new Date(e.startsAt).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
}

/** A url compared loosely: no scheme, no www, no query or trailing slash, lu.ma read as luma.com. */
export function urlKey(u: string): string {
  return u.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/^lu\.ma\//, 'luma.com/').replace(/[?#].*$/, '').replace(/\/+$/, '');
}

/** When the time cursor is moved, which city events stand: the same rule as rooms (started by then). */
export function cityVisibleAt(e: CityEvent, cursor: number | null, now = Date.now()): boolean {
  const t = Date.parse(e.startsAt);
  if (!Number.isFinite(t)) return false;
  return cursor == null ? true : t <= cursor;
}

openView.event = () => useCity.getState().open?.id ?? null;
