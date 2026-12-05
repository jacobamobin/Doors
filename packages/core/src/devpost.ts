import * as cheerio from 'cheerio';

export interface DevpostProfile {
  username: string; name: string; photoUrl: string | null; headline: string | null;
  github: string | null; x: string | null; site: string | null; projectSlugs: string[];
}
export interface DevpostProject {
  slug: string; title: string; tagline: string | null;
  teammates: { username: string; name: string; photoUrl: string | null }[];
  hackathons: { subdomain: string; name: string }[]; prizes: string[];
}
export interface DevpostHackathon {
  subdomain: string; name: string; startsAt: string | null; endsAt: string | null;
  /** Street address when the page has one, else the label ("Stan HQ - Toronto"). */
  location: string | null;
  /** Named judges from the page's Judges section: only what the page states. */
  judges: { name: string; title: string | null; photoUrl: string | null }[];
  /** The public "Participants (N)" count in the page navigation. The list itself needs a Devpost sign-in and is never read. */
  participantsCount: number | null;
}

const RESERVED = new Set(['www', 'info', 'secure', 'help', 'support', 'blog', 'assets', 'cdn']);
const clean = (s: string) => s.replace(/[\u200b-\u200f\u2060\ufeff\u2800]/g, '').replace(/\s+/g, ' ').trim();
const abs = (u: string | undefined) => (u ? (u.startsWith('//') ? `https:${u}` : u) : null);
const isDefaultAvatar = (u: string | null) => !u || /no-avatar|defaults\//.test(u);

export function parseDevpostProfile(html: string, username: string): DevpostProfile {
  const $ = cheerio.load(html);
  const nameEl = $('#portfolio-user-name').first();
  if (!nameEl.length) throw new Error(`Unrecognised Devpost profile page for ${username}`);
  nameEl.find('small').remove();
  const name = clean(nameEl.text());
  if (!name) throw new Error(`Unrecognised Devpost profile page for ${username}: no name`);

  let github: string | null = null, x: string | null = null, site: string | null = null;
  $('#portfolio-user-links a[href]').each((_, el) => {
    const href = $(el).attr('href')!;
    const label = clean($(el).text()).toLowerCase();
    const gh = href.match(/^https?:\/\/(?:www\.)?github\.com\/([^/?#]+)\/?$/i);
    const tw = href.match(/^https?:\/\/(?:www\.)?(?:twitter|x)\.com\/([^/?#]+)\/?$/i);
    if (gh && !github) github = gh[1];
    else if (tw && !x && tw[1].toLowerCase() !== 'devpost') x = tw[1];
    else if (!gh && !tw && !site && (label === 'website' || (!/linkedin|facebook|discord|instagram/i.test(href)))) site = href;
  });
  const bio = clean($('#portfolio-user-bio').text());
  const location = clean($('#portfolio-user-links li').filter((_, el) => $(el).find('.ss-location').length > 0).first().text());
  const photo = abs($('img.user-photo').first().attr('src'));
  const slugs = new Set<string>();
  $('a.link-to-software[href]').each((_, el) => {
    const m = $(el).attr('href')!.match(/\/software\/([^/?#]+)/);
    if (m) slugs.add(m[1]);
  });
  return {
    username, name, photoUrl: isDefaultAvatar(photo) ? null : photo, headline: bio || location || null,
    github, x, site, projectSlugs: [...slugs],
  };
}

export function parseDevpostProject(html: string, slug: string): DevpostProject {
  const $ = cheerio.load(html);
  const title = clean($('#app-title').first().text() || $('h1').first().text());
  const members = $('.software-team-member');
  if (!title || !members.length) throw new Error(`Unrecognised Devpost project page for ${slug}`);
  const teammates: DevpostProject['teammates'] = [];
  members.each((_, el) => {
    const a = $(el).find('a.user-profile-link').last();
    const m = (a.attr('href') ?? '').match(/^https?:\/\/devpost\.com\/([^/?#]+)\/?$/);
    if (!m || m[1] === 'software' || teammates.some((t) => t.username === m[1])) return;
    const photo = abs($(el).find('img').first().attr('src'));
    teammates.push({ username: m[1], name: clean(a.text()) || m[1], photoUrl: isDefaultAvatar(photo) ? null : photo });
  });
  const hackathons: DevpostProject['hackathons'] = [];
  $('.software-list-content a[href]').each((_, el) => {
    const m = $(el).attr('href')!.match(/^https?:\/\/([a-z0-9-]+)\.devpost\.com\/?(?:#.*)?$/i);
    if (!m || RESERVED.has(m[1].toLowerCase())) return;
    const sub = m[1].toLowerCase();
    const text = clean($(el).text());
    const existing = hackathons.find((h) => h.subdomain === sub);
    if (existing) { if (!existing.name && text) existing.name = text; } else hackathons.push({ subdomain: sub, name: text });
  });
  const prizes = [...new Set($('.winner, .label.winner').map((_, el) => clean($(el).text())).get().filter(Boolean))];
  return {
    slug, title, tagline: clean($('p.large').first().text()) || null,
    teammates, hackathons: hackathons.map((h) => ({ ...h, name: h.name || h.subdomain })), prizes,
  };
}

export function parseDevpostHackathon(html: string, subdomain: string): DevpostHackathon {
  const $ = cheerio.load(html);
  const found: { ld: Record<string, any> | null } = { ld: null }; // eslint-disable-line @typescript-eslint/no-explicit-any
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const j = JSON.parse($(el).html() ?? '');
      const types = ([] as string[]).concat(j?.['@type'] ?? []);
      if (!found.ld && types.includes('Event')) found.ld = j;
    } catch { /* ignore malformed blocks */ }
  });
  const ld = found.ld;
  const name = clean(ld?.name ?? $('meta[property="og:title"]').attr('content') ?? $('title').text().split(' - ')[0] ?? '');
  if (!name) throw new Error(`Unrecognised Devpost hackathon page for ${subdomain}`);
  const label = clean($('.info-with-icon').first().text()) || null;
  return {
    subdomain, name,
    startsAt: ld?.startDate ? new Date(ld.startDate).toISOString() : null,
    endsAt: ld?.endDate ? new Date(ld.endDate).toISOString() : null,
    location: ld?.location?.address?.streetAddress ?? label,
    participantsCount: (() => { const m = $('body').text().match(/Participants\s*\((\d[\d,]*)\)/); return m ? Number(m[1].replace(/,/g, '')) : null; })(),
    judges: $('#judges .challenge_judge').map((_, el) => {
      const j = $(el);
      const nm = clean(j.find('strong').first().text());
      const title = clean(j.find('i').first().text()) || null;
      const photo = abs(j.find('img').attr('src'));
      return nm ? { name: nm, title, photoUrl: photo && !/no-avatar/.test(photo) ? photo : null } : null;
    }).get().filter(Boolean).slice(0, 30),
  };
}

export function parseDevpostGallery(html: string): { projectSlugs: string[]; hasNext: boolean } {
  const $ = cheerio.load(html);
  const slugs = new Set<string>();
  $('a.link-to-software[href]').each((_, el) => {
    const m = $(el).attr('href')!.match(/\/software\/([^/?#]+)/);
    if (m) slugs.add(m[1]);
  });
  return { projectSlugs: [...slugs], hasNext: $('a[rel="next"]').length > 0 };
}

const CRUDE = /\b(fuck\w*|shit\w*|dick\w*|cock\w*|porn\w*|sex\w*|nigg\w*|cunt\w*|bitch\w*|penis|vagina|nazi\w*|rape\w*|whore|slut\w*|cum|boob\w*|nsfw|anal)\b/i;
/** Project titles shown in the trail or as evidence: crude ones become "a project". */
export const safeTitle = (t: string) => (CRUDE.test(t) ? 'a project' : t);
