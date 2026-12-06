// "What's on in Toronto this week / tonight / in January?" and "What hackathons are coming up?": plain date questions, answered without a model.
const TZ = 'America/Toronto';
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Toronto wall-clock parts of an instant. */
function parts(d: Date) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(d);
  const g = (t: string) => f.find((p) => p.type === t)!.value;
  return { y: +g('year'), m: +g('month'), d: +g('day'), h: +g('hour'), wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(g('weekday')) };
}
/** The instant of local midnight for a Toronto calendar date (day may overflow, like 32). */
function midnight(y: number, m: number, d: number): Date {
  const guess = new Date(Date.UTC(y, m - 1, d, 5));
  const p = parts(guess);
  return new Date(guess.getTime() - (p.h * 60) * 60000 + (Date.UTC(y, m - 1, d, 5) - guess.getTime()));
}

export interface CityQuery { from: Date; to: Date; label: string; hackathonsOnly: boolean }

export function parseCityQuestion(text: string, now = new Date()): CityQuery | null {
  const t = text.toLowerCase().replace(/[’']/g, "'");
  const hack = /\bhackathons?\b/.test(t) && /\b(coming up|upcoming|next|soon|this month|this week|this weekend|in toronto|nearby|on)\b/.test(t);
  const whatOn = /\b(what'?s|what is|what are|anything|any|show me|list)\b[^?]*\b(on|happening|going on|events?|meetups?)\b/.test(t) && /\b(toronto|tonight|today|tomorrow|this week|this weekend|next week|this month|in (?:january|february|march|april|may|june|july|august|september|october|november|december)|upcoming|coming up)\b/.test(t);
  // Question forms about people or routes are never a list of events, even when they name a hackathon ("who should I team with at SOON Hackathon").
  if (/\b(team|teammate|who|how|meet|intro|introduc|hire|hired|connect|built|build|get me|should i)\b/.test(t) && !/\bwho(?:'s| is| are)? (?:hosting|running)\b/.test(t)) return null;
  if (!hack && !whatOn) return null;
  const p = parts(now);
  const today = midnight(p.y, p.m, p.d);
  const day = (n: number) => midnight(p.y, p.m, p.d + n);
  const mon = MONTHS.findIndex((m) => new RegExp(`\\bin ${m}\\b`).test(t));
  let from = now, to = day(14), label = 'coming up';
  if (/\btonight\b/.test(t)) { from = now; to = day(1); label = 'tonight'; }
  else if (/\btoday\b/.test(t)) { from = today; to = day(1); label = 'today'; }
  else if (/\btomorrow\b/.test(t)) { from = day(1); to = day(2); label = 'tomorrow'; }
  else if (/\bthis weekend\b/.test(t)) { const toSat = (6 - p.wd + 7) % 7; from = p.wd === 0 ? today : day(toSat); to = p.wd === 0 ? day(1) : day(toSat + 2); label = 'this weekend'; }
  else if (/\bnext week\b/.test(t)) { const toMon = ((8 - p.wd) % 7) || 7; from = day(toMon); to = day(toMon + 7); label = 'next week'; }
  else if (/\bthis week\b/.test(t)) { from = now; to = day(((7 - p.wd) % 7) + 1); label = 'this week'; }
  else if (/\bthis month\b/.test(t)) { from = now; to = midnight(p.y, p.m + 1, 1); label = 'this month'; }
  else if (mon >= 0) { const y = mon + 1 < p.m ? p.y + 1 : p.y; from = midnight(y, mon + 1, 1); to = midnight(y, mon + 2, 1); label = `in ${MONTHS[mon][0].toUpperCase()}${MONTHS[mon].slice(1)}`; if (to < now) return null; if (from < now) from = now; }
  else if (hack) { from = now; to = day(400); label = 'coming up'; }
  return { from, to, label, hackathonsOnly: hack };
}

const hm = (iso: string) => { const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)); const g = (t: string) => +f.find((p) => p.type === t)!.value; return g('hour') * 60 + g('minute'); };
/** True when a listing only gave a date: it starts at Toronto midnight and has no end, or ends at midnight or 23:59. */
export function isAllDay(startsAt: string | null | undefined, endsAt?: string | null): boolean {
  if (!startsAt || Number.isNaN(Date.parse(startsAt)) || hm(startsAt) !== 0) return false;
  if (!endsAt || Number.isNaN(Date.parse(endsAt))) return true;
  const e = hm(endsAt);
  return e === 0 || e === 23 * 60 + 59;
}

/** "Dec 15, 2026, 6:00 PM" in Toronto time; "Dec 15, 2026 (all day)" for date-only listings. All date text the server writes uses this, never the UTC date. */
export function torontoDateTime(iso: string | null | undefined, endsAt?: string | null): string | null {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(+d)) return null;
  if (isAllDay(iso, endsAt)) return `${d.toLocaleString('en-CA', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric' })} (all day)`;
  return d.toLocaleString('en-CA', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}
/**
 * The full span in Toronto time: "Fri Dec 4, 8:00 p.m. to Sun Dec 6, 3:00 p.m."; a same-day end gives only its time
 * ("Mon Dec 15, 6:00 p.m. to 9:00 p.m."); no end gives the start alone. Never the UTC date.
 */
export function torontoRange(startsAt: string | null | undefined, endsAt?: string | null): string | null {
  const s = startsAt ? new Date(startsAt) : null;
  if (!s || Number.isNaN(+s)) return null;
  const day = (d: Date) => d.toLocaleString('en-CA', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' }).replace(/,(?= [A-Z][a-z]{2} \d)/, '');
  const time = (d: Date) => d.toLocaleString('en-CA', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  if (isAllDay(startsAt, endsAt)) return `${day(s)} (all day)`;
  const e = endsAt ? new Date(endsAt) : null;
  if (!e || Number.isNaN(+e) || +e <= +s) return `${day(s)}, ${time(s)}`;
  return torontoDate(startsAt) === torontoDate(endsAt) ? `${day(s)}, ${time(s)} to ${time(e)}` : `${day(s)}, ${time(s)} to ${day(e)}, ${time(e)}`;
}
/** "2026-12-15" in Toronto time. */
export function torontoDate(iso: string | null | undefined): string | null {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(+d) ? new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d) : null;
}

/**
 * "Coming up" lists: events that start from now on, or that are on right now and last at most five days (a month-long online run that
 * began in the past is not "coming up"). Sorted by start, earliest first.
 */
export function upcomingOnly<T extends { startsAt: string | null; endsAt: string | null }>(events: T[], now = Date.now()): T[] {
  const DAY = 86400_000;
  return events.filter((e) => {
    if (!e.startsAt) return false;
    const s = Date.parse(e.startsAt);
    if (!Number.isFinite(s)) return false;
    if (s >= now) return true;
    const end = e.endsAt ? Date.parse(e.endsAt) : s + 2 * DAY;
    return end >= now && end - s <= 5 * DAY;
  }).sort((x, y) => Date.parse(x.startsAt!) - Date.parse(y.startsAt!));
}
