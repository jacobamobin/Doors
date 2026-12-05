// City layer: the public Luma discover and calendar feeds, parsed into plain rows. No sign-in is used anywhere.
export interface CityHost { name: string; url: string | null; lumaId: string | null; instagram: string | null; x: string | null; headline: string | null; photoUrl: string | null }
export interface LumaListing {
  apiId: string; name: string; url: string; startsAt: string | null; endsAt: string | null;
  lat: number | null; lng: number | null; venueName: string | null; address: string | null; placeExternalId: string | null;
  hosts: CityHost[]; attendeeCount: number | null; featuredGuests: CityHost[]; calendarId: string | null; calendarName: string | null; calendarDesc: string | null;
  calendarCity: string | null; virtual: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const host = (h: any): CityHost | null => (h?.name ? { name: String(h.name), url: h.username ? `https://luma.com/user/${h.username}` : null, lumaId: h.api_id ?? null, instagram: h.instagram_handle ?? null, x: h.twitter_handle ?? null, headline: h.bio_short ?? null, photoUrl: h.avatar_url ?? null } : null);

/** One page of a discover or calendar listing. Private or unlisted events are dropped. */
export function parseLumaListing(json: unknown): { items: LumaListing[]; next: string | null } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = json as any;
  const items: LumaListing[] = [];
  for (const en of Array.isArray(d?.entries) ? d.entries : []) {
    const ev = en?.event;
    if (!ev?.name || !ev?.url || (ev.visibility && ev.visibility !== 'public')) continue;
    const geo = ev.geo_address_info ?? {};
    const c = ev.coordinate ?? geo.place_coordinate ?? null;
    items.push({
      apiId: en.api_id ?? ev.api_id, name: String(ev.name), url: `https://luma.com/${ev.url}`, startsAt: ev.start_at ?? en.start_at ?? null, endsAt: ev.end_at ?? null,
      lat: typeof c?.latitude === 'number' ? c.latitude : null, lng: typeof c?.longitude === 'number' ? c.longitude : null,
      venueName: geo.address ?? geo.short_address ?? null, address: geo.full_address ?? geo.short_address ?? null, placeExternalId: geo.place_id ? `luma:${geo.place_id}` : null,
      hosts: (Array.isArray(en.hosts) ? en.hosts : []).map(host).filter((h: CityHost | null): h is CityHost => h !== null),
      attendeeCount: typeof en.guest_count === 'number' ? en.guest_count : null,
      featuredGuests: ev.show_guest_list ? (Array.isArray(en.featured_guests) ? en.featured_guests : []).map(host).filter((h: CityHost | null): h is CityHost => h !== null) : [],
      calendarId: en.calendar?.api_id ?? ev.calendar_api_id ?? null, calendarName: en.calendar?.name ?? null, calendarDesc: en.calendar?.description_short ?? null,
      calendarCity: en.calendar?.location?.city ?? null, virtual: ev.location_type === 'online' || !c,
    });
  }
  return { items, next: d?.has_more && d?.next_cursor ? String(d.next_cursor) : null };
}

export const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
export const TORONTO = { lat: 43.6532, lng: -79.3832 };
export const WATERLOO = { lat: 43.4643, lng: -80.5204 };
export const inScope = (lat: number, lng: number) => km(TORONTO, { lat, lng }) <= 60 || km(WATERLOO, { lat, lng }) <= 25;

const TECH = /\b(ai|a\.i\.|artificial intelligence|ml|machine learning|llms?|gpt|agents?|agentic|hack(?:athon|athons|er|ers|s|ing)?|tech|technology|software|developers?|dev|devops|engineers?|engineering|coding|code|programming|python|rust|javascript|typescript|react|data|analytics|cloud|aws|gcp|azure|kubernetes|cyber(?:security)?|security|infosec|blockchain|crypto|web3|startups?|founders?|vc|venture|saas|product|ux|ui|robot(?:ics)?|quantum|gpu|open ?source|api|fintech|biotech|deeptech|demo day|pitch|buildathon|build club|gdg|cs|computer science|vibe|cursor|claude|openai|gemini|grok|xai|nvidia|vllm|hardware|iot|embedded|vr|game dev|no-?code|makers?|techto|spacexsi|praktikai|devpost|tinkerers?|founder)\b/i;
const NON = /\b(yoga|pilates|run club|running|marathon|walk|wine|beer|brunch|dinner|cooking|baking|pottery|painting|knit|crochet|book club|poetry|dance|salsa|dj|concert|comedy|karaoke|trivia|singles|speed dating|dating|dogs?|puppy|tie-?dye|meditation|wellness|fitness|hike|ski|skating|bike|cycling|mindful|therapy|church|prayer|kids|toddler|baby|holiday party|christmas|market|craft|padel|pickleball|tennis|soccer|basketball|volleyball|yoga|sound bath|tarot|astrology)\b/i;

/** Cheap tech test first. 'unclear' goes to Qwen. */
export function classifyTech(l: Pick<LumaListing, 'name' | 'calendarName' | 'calendarDesc'>): 'tech' | 'no' | 'unclear' {
  const inName = TECH.test(l.name);
  if (inName && !NON.test(l.name)) return 'tech';
  if (NON.test(l.name) && !inName) return 'no';
  if (inName) return 'tech';
  if (TECH.test(l.calendarName ?? '') || TECH.test((l.calendarDesc ?? '').slice(0, 200))) return 'tech';
  return 'unclear';
}

export function tagsFor(l: Pick<LumaListing, 'name' | 'calendarName'>): string[] {
  const t = `${l.name} ${l.calendarName ?? ''}`;
  const tags: string[] = [];
  const add = (tag: string, re: RegExp) => { if (re.test(t)) tags.push(tag); };
  add('hackathon', /hack|buildathon/i); add('ai', /\b(ai|ml|llm|gpt|agents?|agentic|machine learning|claude|openai|grok|xai|vllm)\b/i); add('startup', /startup|founder|venture|vc\b|demo day|pitch/i);
  add('web3', /crypto|web3|blockchain/i); add('security', /security|cyber|infosec/i); add('design', /\bux\b|\bui\b|design/i); add('robotics', /robot|hardware|iot|embedded/i);
  add('data', /\bdata\b|analytics/i); add('student', /university|uoft|tmu|waterloo|campus|gdg|csec|cscu|club/i); add('meetup', /meetup|night|social|mixer/i);
  return tags;
}
