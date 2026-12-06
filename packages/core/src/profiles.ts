// Public profile pages a person keeps themselves (Devpost, GitHub, LinkedIn's logged-out view): the links they list and the facts they state.
// Text only: profile photos are never read.
import * as cheerio from 'cheerio';
import { normHandle } from './social';

export type LinkPlatform = 'linkedin' | 'github' | 'x' | 'instagram' | 'tiktok' | 'youtube' | 'devpost' | 'site' | 'other';
export interface ProfileLink { platform: LinkPlatform; handle: string | null; url: string }
export interface ProfileFacts {
  name: string | null; bio: string | null; location: string | null; skills: string[]; links: ProfileLink[];
  company: string | null; jobTitle: string | null; school: string | null; headline: string | null;
  /** Devpost only: the number of hackathons on the profile. */
  hackathons?: number | null;
}

/** LinkedIn path segments after /in/ or /pub/ that are site pages, not a person's slug. */
const LINKEDIN_NOT_PROFILES = new Set(['dir', 'directory', 'search', 'login', 'signup', 'feed', 'jobs', 'company', 'school', 'learning', 'pulse', 'posts', 'help']);

/** What a link points at, with the handle or slug when it is a profile on a known platform. */
export function classifyLink(raw: string): ProfileLink | null {
  let u: URL;
  try { u = new URL(raw.trim().startsWith('http') ? raw.trim() : `https://${raw.trim()}`); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile|[a-z]{2})\./, '');
  const parts = u.pathname.split('/').filter(Boolean);
  const url = u.href;
  if (host === 'linkedin.com') {
    // A profile is /in/<slug> or /pub/<slug>/...; /pub/dir/<first>/<last> and /in/dir are LinkedIn's name-search pages, not anyone's profile.
    const slug = parts[1] ? decodeURIComponent(parts[1]).toLowerCase() : '';
    if ((parts[0] === 'in' || parts[0] === 'pub') && slug && !LINKEDIN_NOT_PROFILES.has(slug) && /^[\p{L}\p{N}_-]{2,100}$/u.test(slug)) return { platform: 'linkedin', handle: slug, url: `https://www.linkedin.com/in/${slug}/` };
    return null;
  }
  if (host === 'github.com') return parts[0] ? { platform: 'github', handle: normHandle(parts[0]), url: `https://github.com/${parts[0]}` } : null;
  if (host === 'twitter.com' || host === 'x.com') { const h = normHandle(parts[0]); return h ? { platform: 'x', handle: h, url: `https://x.com/${h}` } : null; }
  if (host === 'instagram.com') { const h = normHandle(parts[0]); return h ? { platform: 'instagram', handle: h, url: `https://www.instagram.com/${h}/` } : null; }
  if (host === 'tiktok.com') { const h = normHandle(parts[0]?.replace(/^@/, '')); return h ? { platform: 'tiktok', handle: h, url: `https://www.tiktok.com/@${h}` } : null; }
  if (host === 'youtube.com') { const h = parts[0]?.startsWith('@') ? normHandle(parts[0]) : null; return h ? { platform: 'youtube', handle: h, url: `https://www.youtube.com/@${h}` } : null; }
  if (host === 'devpost.com') return parts[0] ? { platform: 'devpost', handle: parts[0].toLowerCase(), url: `https://devpost.com/${parts[0]}` } : null;
  if (/(facebook|discord|t\.me|wa\.me|mailto)/.test(host)) return { platform: 'other', handle: null, url };
  return { platform: 'site', handle: null, url };
}

const tidy = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim() || null;
const uniq = (links: ProfileLink[]) => links.filter((l, i) => links.findIndex((x) => x.url === l.url) === i);

/** A Devpost profile page: name, bio, location, the links block (Website, GitHub, LinkedIn, Twitter...), skills and hackathon count. */
export function parseDevpostProfilePage(html: string): ProfileFacts | null {
  const $ = cheerio.load(html);
  if (!$('#portfolio-user-info').length) return null;
  const name = tidy($('#portfolio-user-name').clone().children('small').remove().end().text());
  const links: ProfileLink[] = [];
  $('#portfolio-user-links a[href]').each((_, a) => { const l = classifyLink($(a).attr('href') ?? ''); if (l) links.push(l); });
  const location = tidy($('#portfolio-user-links li').filter((_, li) => $(li).find('.ss-location').length > 0).first().text());
  const skills = $('.portfolio-tags li').map((_, li) => tidy($(li).text())).get().filter((s): s is string => !!s).slice(0, 30);
  const hk = $('#portfolio-navigation a[href$="/challenges"] .totals').first().text().trim();
  return { name, bio: tidy($('#portfolio-user-bio').text()), location, skills, links: uniq(links), company: null, jobTitle: null, school: null, headline: null, hackathons: hk ? Number(hk.replace(/,/g, '')) || 0 : null };
}

/** A GitHub profile page (HTML, no API key): bio, organisation, location, website and the social accounts the person lists. */
export function parseGithubProfile(html: string): ProfileFacts | null {
  const $ = cheerio.load(html);
  if (!$('.vcard-details').length && !$('.user-profile-bio').length) return null;
  const links: ProfileLink[] = [];
  $('.vcard-details li[itemprop="url"] a[href], .vcard-details li[itemprop="social"] a[href]').each((_, a) => { const l = classifyLink($(a).attr('href') ?? ''); if (l) links.push(l); });
  const company = tidy($('.vcard-details [itemprop="worksFor"]').text());
  return {
    name: null, bio: tidy($('.user-profile-bio').attr('data-bio-text') ?? $('.user-profile-bio').text()), location: tidy($('.vcard-details [itemprop="homeLocation"]').text()),
    skills: [], links: uniq(links), company: company?.replace(/^@/, '') ?? null, jobTitle: null, school: null, headline: null,
  };
}

interface LdPerson { '@type'?: string; name?: string; jobTitle?: string | string[]; worksFor?: { name?: string }[] | { name?: string }; alumniOf?: { '@type'?: string; name?: string }[] | { '@type'?: string; name?: string }; address?: { addressLocality?: string; addressCountry?: string }; description?: string; sameAs?: string | string[] }

/** LinkedIn's logged-out profile page: the Person JSON-LD (headline, current company, schools, location, about). Null behind the auth wall. */
export function parseLinkedInProfile(html: string): ProfileFacts | null {
  const $ = cheerio.load(html);
  let person: LdPerson | null = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const j = JSON.parse($(el).text());
      const graph: LdPerson[] = Array.isArray(j['@graph']) ? j['@graph'] : [j];
      person ??= graph.find((g) => g['@type'] === 'Person') ?? null;
    } catch { /* not JSON */ }
  });
  const p = person as LdPerson | null;
  if (!p) return null;
  const arr = <T,>(x: T | T[] | undefined): T[] => (x == null ? [] : Array.isArray(x) ? x : [x]);
  const company = arr(p.worksFor)[0]?.name ?? null;
  const school = arr(p.alumniOf).find((a) => !a['@type'] || /School|College|University|Educational/i.test(a['@type'] ?? ''))?.name ?? null;
  const jobTitle = arr(p.jobTitle)[0] ?? null;
  const headline = tidy($('meta[property="og:title"]').attr('content')?.replace(/\s*\|\s*LinkedIn\s*$/, '').split(' - ').slice(1).join(' - ')) ?? (jobTitle && company ? `${jobTitle} at ${company}` : jobTitle);
  const location = tidy([p.address?.addressLocality, p.address?.addressCountry].filter(Boolean).join(', '));
  const links = arr(p.sameAs).map(classifyLink).filter((l): l is ProfileLink => !!l);
  return { name: tidy(p.name), bio: tidy(p.description), location, skills: [], links, company: tidy(company), jobTitle: tidy(jobTitle), school: tidy(school), headline };
}

/** "Software Engineer at Shopify" from the stated title and company, else the headline. */
export function roleLine(f: { jobTitle?: string | null; company?: string | null; headline?: string | null }): string | null {
  if (f.jobTitle && f.company) return `${f.jobTitle} at ${f.company}`;
  return f.headline ?? (f.company ? `Works at ${f.company}` : null);
}

/**
 * The hosted scraper's markdown for linkedin.com/in/<slug>: "# Name", a bold headline, "- **Location**: X", "## About", "## Employment
 * History" (### [Company] then "- 2026-05-01 - now: Title"), "## Current Organization: [Company]", "## Education" ("- School: Degree (dates)").
 * Contact details are never read.
 */
export function parseLinkedInMarkdown(md: string): ProfileFacts | null {
  const name = tidy(/^#\s+(.+)$/m.exec(md)?.[1]);
  if (!name) return null;
  const section = (title: string) => { const m = new RegExp(`^## ${title}[^\\n]*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm').exec(md); return m?.[1] ?? ''; };
  const headline = tidy(/^\*\*(.+?)\*\*\s*$/m.exec(md.split(/^## /m)[0])?.[1]);
  const location = tidy(/^- \*\*Location\*\*:\s*(.+)$/m.exec(md)?.[1])?.replace(/\s*\([A-Z]{2}\)$/, '') ?? null;
  const about = tidy(section('About'))?.slice(0, 600) ?? null;
  const current = tidy(/^## Current Organization:\s*\[?([^\]\n]+)/m.exec(md)?.[1]);
  // Current jobs: entries under a company heading whose date range ends "now"; prefer the stated current organisation.
  const jobs: { company: string; title: string }[] = [];
  let company = '';
  for (const line of section('Employment History').split('\n')) {
    const h = /^###\s+\[?([^\]\n]+?)\]?(?:\(.*\))?\s*$/.exec(line);
    if (h) { company = h[1].trim(); continue; }
    const j = /^- \d{4}-\d{2}-\d{2} - now:\s*(.+)$/.exec(line);
    if (j && company) jobs.push({ company, title: j[1].trim() });
  }
  const job = jobs.find((j) => j.company === current) ?? jobs[0] ?? null;
  const schools = section('Education').split('\n').map((l) => /^- ([^:]+):\s*.*?\((\d{4})-\d{2}-\d{2} - (\d{4}|now)/.exec(l)).filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ name: m[1].trim(), start: Number(m[2]), uni: /universit|college|polytechnic|institute|école|school of/i.test(m[1]) }));
  schools.sort((a, b) => Number(b.uni) - Number(a.uni) || b.start - a.start);
  return { name, bio: about, location, skills: [], links: [], company: job?.company ?? current ?? null, jobTitle: job?.title ?? null, school: schools[0]?.name ?? null,
    headline: headline && location && headline.replace(/\s*\([A-Z]{2}\)$/, '') === location ? null : headline };
}
