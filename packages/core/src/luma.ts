import * as cheerio from 'cheerio';
import type { JobSpec } from './queue';

export interface LumaPerson { lumaId: string; name: string; photoUrl: string | null; x?: string | null; instagram?: string | null; site?: string | null; headline?: string | null }
export interface LumaEvent {
  name: string; url: string; startsAt: string | null; endsAt: string | null; venueName: string | null;
  address: string | null; lat: number | null; lng: number | null; placeExternalId: string | null;
  hosts: LumaPerson[]; guests: LumaPerson[];
  /** Public guest count, and whether the host shows the guest list to visitors (featured guests are only kept when they do). */
  guestCount: number | null; showGuestList: boolean;
}

const LUMA_HOSTS = new Set(['lu.ma', 'luma.com', 'www.luma.com', 'www.lu.ma']);

export const lumaSlug = (url: string): string | null => {
  try {
    const u = new URL(url);
    if (!LUMA_HOSTS.has(u.hostname)) return null;
    return u.pathname.split('/').filter(Boolean)[0] ?? null;
  } catch { return null; }
};

function person(h: any): LumaPerson | null { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!h?.api_id || !h?.name) return null;
  return {
    lumaId: h.api_id, name: h.name, photoUrl: h.avatar_url ?? null, x: h.twitter_handle ?? null,
    instagram: h.instagram_handle ?? null, site: h.website ?? null, headline: h.bio_short ?? null,
  };
}

export function parseLumaEvent(html: string, url: string): LumaEvent {
  const $ = cheerio.load(html);
  const raw = $('#__NEXT_DATA__').html();
  let data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  try { data = raw ? JSON.parse(raw)?.props?.pageProps?.initialData?.data : null; } catch { data = null; }
  const ev = data?.event;
  if (!ev?.name) throw new Error(`Unrecognised Luma event page (no embedded event data) for ${url}`);
  const geo = ev.geo_address_info ?? {};
  const coord = ev.coordinate ?? geo.place_coordinate ?? null;
  const people = (xs: unknown) => (Array.isArray(xs) ? xs : []).map(person).filter((p): p is LumaPerson => p !== null);
  return {
    name: ev.name,
    url: ev.url ? `https://luma.com/${ev.url}` : url,
    startsAt: ev.start_at ?? data.start_at ?? null,
    endsAt: ev.end_at ?? null,
    venueName: geo.address ?? geo.short_address ?? null,
    address: geo.full_address ?? geo.short_address ?? geo.address ?? null,
    lat: typeof coord?.latitude === 'number' ? coord.latitude : null,
    lng: typeof coord?.longitude === 'number' ? coord.longitude : null,
    placeExternalId: geo.place_id ? `luma:${geo.place_id}` : null,
    hosts: people(data.hosts),
    guests: ev.show_guest_list ? people(data.featured_guests) : [],
    guestCount: typeof data.guest_count === 'number' ? data.guest_count : null,
    showGuestList: ev.show_guest_list === true,
  };
}

export function classifyEventUrl(url: string): JobSpec | null {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const slug = lumaSlug(u.href);
  if (slug) return { kind: 'luma_event', key: slug, payload: { url: `https://luma.com/${slug}` } };
  const m = u.hostname.match(/^([a-z0-9-]+)\.devpost\.com$/i);
  if (m && !['www', 'info', 'secure', 'help'].includes(m[1].toLowerCase()))
    return { kind: 'devpost_hackathon', key: m[1].toLowerCase(), payload: { subdomain: m[1].toLowerCase(), full: true } };
  return { kind: 'web_page', key: u.href, payload: { url: u.href } };
}

/** For links people type or paste: https only, and only Luma or Devpost hackathon pages (never arbitrary hosts). */
export function classifyUserEventUrl(url: string): JobSpec | null {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const spec = classifyEventUrl(u.href);
  return spec && spec.kind !== 'web_page' ? spec : null;
}
