/** Company names, matched exactly after normalisation, and roles read only from a stated job title. */

const SUFFIX = /\b(?:inc|incorporated|ltd|limited|llc|llp|corp|corporation|co|company|canada|canadian|technologies|technology|holdings|group|the)\b/g;

export function normCompany(name: string): string {
  return name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(SUFFIX, ' ').replace(/\s+/g, ' ').trim();
}

/** Not companies: placeholders people put in a profile. */
export const NOT_A_COMPANY = /^(?:stealth(?:\s+startup)?|self[- ]employed|freelance|freelancer|student|n\/?a|none|unemployed|independent|open to work|looking for.*|-|\.)$/i;

export type CompanyRole = 'recruiter' | 'founder' | 'manager' | 'engineer' | 'intern' | 'other';

/** The role from a job title the person stated; never from anything else. */
export function roleFromTitle(title: string | null | undefined): CompanyRole {
  const t = (title ?? '').toLowerCase();
  if (!t) return 'other';
  if (/recruit|talent|sourcer|people ops|hiring/.test(t)) return 'recruiter';
  if (/founder|\bceo\b|\bcto\b|\bcoo\b|owner|co-founder/.test(t)) return 'founder';
  if (/intern|co-?op|student/.test(t)) return 'intern';
  if (/manager|director|head of|\bvp\b|lead\b/.test(t)) return 'manager';
  if (/engineer|developer|swe\b|programmer|scientist|researcher|architect|devops|sre\b/.test(t)) return 'engineer';
  return 'other';
}

/** Order to show people outside your network: the ones who can hire or refer first. */
export const ROLE_RANK: Record<CompanyRole, number> = { recruiter: 0, manager: 1, founder: 2, engineer: 3, other: 4, intern: 5 };

/** A Nominatim result is only accepted when its own name contains the company's words (so "Shopify Toronto" never lands on a street). */
export function nameMatches(company: string, resultName: string): boolean {
  const a = normCompany(company), b = normCompany(resultName);
  return !!a && !!b && (a === b || b.includes(a) || a.includes(b));
}

/** Which tags an OSM office value gets. */
export function tagsForOffice(office: string): string[] {
  if (/financial|insurance|bank/.test(office)) return ['finance'];
  if (/it|software/.test(office)) return ['tech'];
  if (/research/.test(office)) return ['research', 'tech'];
  if (/coworking/.test(office)) return ['coworking'];
  return [office];
}

export type PoiGroup = 'company' | 'coworking' | 'school' | 'food' | 'venue' | 'other';

/** Map group for a place from its Overture category (and top-level category). */
export function poiGroup(category: string | null | undefined, top?: string | null): PoiGroup {
  const c = (category ?? '').toLowerCase(), t = (top ?? '').toLowerCase();
  if (/cowork|incubat|accelerator/.test(c)) return 'coworking';
  if (/software|information_technology|it_service|computer|data_|corporate_or_business_office|business_consult|b2b|engineering_service|financial|bank|insurance|advertising|marketing|legal|lawyer|accounting|architect|telecom|research|venture|investment|recruit|staffing|business_office|technology|internet|web_design|app_dev/.test(c)) return 'company';
  if (/event_venue|music_venue|theatre_venue|convention|conference|party_and_event|banquet|exhibition/.test(c)) return 'venue';
  if (t === 'education' || /universit|college|school/.test(c)) return /driving|dance|music|art_school|yoga|pilates|language|cooking|martial/.test(c) ? 'other' : 'school';
  if (t === 'food_and_drink' || /cafe|coffee|restaurant|bar$|pub$/.test(c)) return 'food';
  return 'other';
}

/** "https://www.shopify.com/ca" -> "shopify.com". */
export function domainOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try { return new URL(/^https?:/i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, '').toLowerCase() || null; } catch { return null; }
}
