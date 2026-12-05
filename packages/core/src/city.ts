// City layer: the public Luma discover and calendar feeds, parsed into plain rows. No sign-in is used anywhere.
export interface CityHost { name: string; url: string | null; lumaId: string | null; instagram: string | null; x: string | null; headline: string | null; photoUrl: string | null }
export interface LumaListing {
  apiId: string; name: string; url: string; startsAt: string | null; endsAt: string | null;
  lat: number | null; lng: number | null; venueName: string | null; address: string | null; placeExternalId: string | null;
  hosts: CityHost[]; attendeeCount: number | null; featuredGuests: CityHost[]; calendarId: string | null; calendarName: string | null; calendarDesc: string | null;
  calendarCity: string | null; virtual: boolean; coverUrl?: string | null;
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
      calendarCity: en.calendar?.location?.city ?? null, virtual: ev.location_type === 'online' || !c, coverUrl: typeof ev.cover_url === 'string' ? ev.cover_url : null,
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

const STRONG = /\b(ai|a\.i\.|artificial intelligence|ml|machine learning|llms?|gpt|agentic|agents?|hack(?:athon|athons|er|ers|s|ing)?|software|developers?|devops|engineers?|engineering|coding|code|programming|python|rust|javascript|typescript|react|data science|analytics|cloud|aws|kubernetes|cyber(?:security)?|infosec|blockchain|crypto|web3|startups?|founders?|saas|robot(?:ics)?|quantum|gpu|open ?source|fintech|biotech|deeptech|demo day|buildathon|gdg|computer science|vibe coding|cursor|claude|openai|grok|xai|nvidia|vllm|hardware|iot|embedded|devpost|tech|technology|product management|ux|ui)\b/i;
const NON_STRICT = /\b(spa|skin|skincare|beauty|facial|massage|salon|nails?|hair|makeup|wellness|fitness|gym|workout|yoga|pilates|run club|running|food|foodie|restaurant|tasting|cocktail|nightlife|party|club night|dj|dating|singles|speed dating|mixer|wine|beer|brunch|dinner|dance|concert|comedy|karaoke|meditation|sound bath|tarot|astrology|market|craft|pottery|painting|fashion|thrift|skate|hike|padel|pickleball)\b/i;
const NON_HARD = /\b(spa|skin|skincare|beauty|facial|massage|salon|nails?|hair|makeup|wellness|fitness|gym|workout|yoga|pilates|dating|singles|speed dating|tarot|astrology|meditation|sound bath|fashion|jewellery|jewelry|pottery|painting)\b/i;
const OTHER_CITY = /\b(delhi|ncr|mumbai|bangalore|bengaluru|hyderabad|pune|chennai|london|paris|berlin|new york|nyc|san francisco|sf bay|los angeles|seattle|boston|austin|chicago|miami|vancouver|montreal|montr[eé]al|calgary|edmonton|ottawa|singapore|dubai|sydney|melbourne|tokyo|lagos|nairobi|karachi|lahore|dhaka)\b/i;
const GTA = /\b(toronto|waterloo|kitchener|cambridge|guelph|mississauga|brampton|markham|vaughan|richmond hill|oakville|burlington|hamilton|scarborough|etobicoke|north york|ajax|pickering|oshawa|whitby|newmarket|aurora|ontario|gta|mcmaster|uoft|uofthacks|makeuoft|university of toronto|u of t|tmu|ryerson|york university|uwaterloo|laurier|sheridan|seneca|humber|centennial|george brown|ocad|conestoga|ontario tech|queens quay|bay st|king st|yonge|spadina|niagara st|peel|hack the 6ix|hackthe6ix|metropolitan|elle ?hacks)\b/i;

/** True when the title or place names another city, or (for lists without coordinates) the place text is not in the GTA / Waterloo region. */
export const wrongCity = (name: string, placeText: string | null, needGta = false) => OTHER_CITY.test(name) || (needGta && !GTA.test(placeText ?? '') && !GTA.test(name));

/** Strict tech test: wellness, beauty, fitness, food, nightlife and dating are out unless the title has a clear tech term. */
export function classifyTech(l: Pick<LumaListing, 'name' | 'calendarName' | 'calendarDesc'>): 'tech' | 'no' | 'unclear' {
  if (STRONG.test(l.name)) return NON_HARD.test(l.name) && !/\b(ai|hack(?:athon|s)?|software|developers?|startups?|founders?|llm|machine learning|data|code|coding|infosec|cyber(?:security)?|security)\b/i.test(l.name) ? 'no' : 'tech';
  if (NON_STRICT.test(l.name) || NON_STRICT.test(l.calendarName ?? '')) return 'no';
  if (STRONG.test(l.calendarName ?? '')) return 'unclear';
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
