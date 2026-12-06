// Whether a person's own words say they work at a company NOW, used to, or are about to join, and a clean phrase for it.
// Read from the company_people evidence (their headline, profile or site) and title; dates beat keywords.

export type Employment = 'current' | 'past' | 'future';

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const SEASON: Record<string, [number, number]> = { winter: [0, 3], w: [0, 3], spring: [4, 5], summer: [4, 7], s: [4, 7], fall: [8, 11], autumn: [8, 11], f: [8, 11] };
const yr = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
const NOW_WORD = /^(?:present|now|current|today|ongoing)$/i;

/** One date token: "May 2025", "09/2025", "Summer 2025", "F26", "2025" -> [start, end] of that period (ms), or 'now'. */
function period(tok: string): [number, number] | 'now' | null {
  const t = tok.trim().replace(/[.,]$/, '');
  if (NOW_WORD.test(t)) return 'now';
  let m = /^([a-z]{3,9})\.?\s+(\d{4})$/i.exec(t);
  if (m) {
    const k = m[1].toLowerCase();
    const mon = MONTHS[k.slice(0, k === 'sept' ? 4 : 3)];
    if (mon !== undefined && (k.length === 3 || k === 'sept' || /^(?:january|february|march|april|may|june|july|august|september|october|november|december)$/.test(k))) return [Date.UTC(yr(m[2]), mon, 1), Date.UTC(yr(m[2]), mon + 1, 1) - 1];
    const s = SEASON[k];
    if (s) return [Date.UTC(yr(m[2]), s[0], 1), Date.UTC(yr(m[2]), s[1] + 1, 1) - 1];
  }
  m = /^(\d{1,2})\/(\d{4})$/.exec(t);
  if (m) return [Date.UTC(Number(m[2]), Number(m[1]) - 1, 1), Date.UTC(Number(m[2]), Number(m[1]), 1) - 1];
  m = /^([WSF])(\d{2})$/i.exec(t);
  if (m) { const s = SEASON[m[1].toLowerCase()]; return [Date.UTC(yr(m[2]), s[0], 1), Date.UTC(yr(m[2]), s[1] + 1, 1) - 1]; }
  m = /^(\d{4})$/.exec(t);
  if (m && Number(m[1]) > 1990 && Number(m[1]) < 2100) return [Date.UTC(Number(m[1]), 0, 1), Date.UTC(Number(m[1]) + 1, 0, 1) - 1];
  return null;
}

const TOK = String.raw`(?:(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|winter|spring|summer|fall|autumn)\.?\s+\d{4}|\d{1,2}\/\d{4}|[WSF]\d{2}|present|now)`;
const RANGE = new RegExp(String.raw`(${TOK})\s*(?:-|–|—|to)\s*(${TOK}|\d{4})`, 'i');
const SINGLE = new RegExp(String.raw`(?:^|[\s(·|,])((?:winter|spring|summer|fall|autumn)\s+\d{4}|[WSF]\d{2})(?=$|[\s),·|])`, 'i');

/** What dates in the text say, relative to now; null when there are none. */
export function datedStatus(text: string, now = Date.now()): Employment | null {
  const r = RANGE.exec(text);
  if (r) {
    const a = period(r[1]), b = period(r[2]);
    const start = a === 'now' ? now : a?.[0];
    const end = b === 'now' ? Infinity : b?.[1];
    if (start != null && end != null) return start > now ? 'future' : end < now ? 'past' : 'current';
  }
  const s = SINGLE.exec(text);
  if (s) {
    const p = period(s[1]);
    if (p && p !== 'now') return p[0] > now ? 'future' : p[1] < now ? 'past' : 'current';
  }
  return null;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * current | past | future for one company row. Dates win ("May 2025 - Aug 2025" is past, "Jan 2026 – Present" current); then the
 * person's own words near the company name: previously / prev / used to / former / ex / before that -> past; incoming / joining -> future.
 */
export function employmentOf(evidence: string, title: string | null, company: string, now = Date.now()): Employment {
  const text = `${title ?? ''} | ${evidence}`.replace(/\(read by an agent\)/gi, '').replace(/\s+/g, ' ');
  const d = datedStatus(text, now);
  if (d) return d;
  const co = `@?${esc(company.trim()).replace(/\s+/g, '\\s*')}`;
  const words = '(?:\\S+\\s+){0,10}?';
  if (new RegExp(`\\b(?:incoming|joining|will join|starting at|soon at)\\W+(?:\\S+\\W+){0,4}?${co}`, 'i').test(text) || new RegExp(`${co}\\W*\\(?\\s*incoming`, 'i').test(text) || /^\s*(?:incoming|joining)\b/i.test(title ?? '')) return 'future';
  if (new RegExp(`\\b(?:previously|prev\\.?|used to|former(?:ly)?|ex|past experience|before that|have previously|was|worked at|interned at|internships?)\\b\\W+${words}${co}`, 'i').test(text)) {
    // "Currently at Shopify, previously X" keeps Shopify current
    if (!new RegExp(`\\b(?:currently|now)\\b\\W+(?:\\S+\\W+){0,3}?${co}`, 'i').test(text)) return 'past';
  }
  if (/^\s*(?:prev\.?|ex|former|previously worked at)\s*$/i.test(title ?? '')) return 'past';
  return 'current';
}

const GENERIC_TITLE = /^(?:company|current company(?::.*)?|currently at|none|null|works at|previously worked at|prev\.?|ex|eng|role|internship|intern|joining.*)$/i;

/** "Software Engineer Intern at Shopify" from a title and company; "Works at Shopify" when the title says nothing. Never the raw evidence. */
export function rolePhrase(title: string | null, company: string, status: Employment = 'current'): string {
  let t = (title ?? '').replace(/\s*\(.*$/, '').replace(new RegExp(`\\s*(?:@|at)\\s*${esc(company)}.*$`, 'i'), '').replace(/\s*[-–—]\s*incoming$/i, '').replace(/^(?:incoming|prev\.?|former)\s+/i, '').trim();
  if (t.length > 60) t = t.slice(0, 60).replace(/\s+\S*$/, '');
  const generic = !t || GENERIC_TITLE.test(t) || t.toLowerCase() === company.toLowerCase();
  // "Used to work at RBC (Digital Platform Engineering Internship)": the title as written, never forced into "was a ..."
  if (status === 'past') return generic ? `Used to work at ${company}` : `Used to work at ${company} (${t})`;
  if (status === 'future') return generic ? `Joining ${company}` : `Joining ${company} (${t})`;
  return generic ? `Works at ${company}` : `${t.charAt(0).toUpperCase()}${t.slice(1)} at ${company}`;
}

/** A location in the role slot ("toronto", "Toronto, Ontario, Canada") is not a role. */
export function isLocationLike(s: string | null | undefined, location?: string | null): boolean {
  const t = (s ?? '').trim();
  if (!t) return false;
  if (location && t.toLowerCase() === location.trim().toLowerCase()) return true;
  if (/[@|]|\b(?:university|college|school|institute|polytechnic|academy|at|engineer|developer|founder|student|intern|designer|manager|lead|cto|ceo|scientist|researcher|analyst|swe|cs)\b/i.test(t)) return false;
  return /\b(?:toronto|ontario|canada|waterloo|markham|mississauga|brampton|scarborough|vaughan|ottawa|montr[eé]al|vancouver|gta|richmond hill|oakville|hamilton|london|kitchener|usa|united states|new york|san francisco|bay area|quebec|british columbia|alberta|calgary|edmonton)\b/i.test(t) && t.split(/\s+/).length <= 6;
}

