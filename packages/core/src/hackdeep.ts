// Deep reads of public Devpost hackathon pages: sponsors with tiers, prize tracks, gallery cards (project, tagline, team, prizes won) and project pages (built with, links).
import * as cheerio from 'cheerio';

const clean = (s: string) => s.replace(/[​-‏⁠﻿⠀]/g, '').replace(/\s+/g, ' ').trim();
const abs = (u: string | undefined) => (u ? (u.startsWith('//') ? `https:${u}` : u) : null);

export interface HackSponsor { name: string; tier: string | null; url: string | null; logoUrl: string | null }
export interface HackPrize { name: string; value: string | null; winners: number | null; text: string | null; sponsored: boolean }
export interface HackJudge { name: string; title: string | null }
export interface HackPage {
  venueText: string | null; address: string | null; dates: string | null; tagline: string | null; participants: number | null; inPerson: boolean | null;
  sponsors: HackSponsor[]; prizes: HackPrize[]; judges: HackJudge[]; themes: string[];
}

/** The hackathon landing page: stated venue text, sponsors in tier order, prize tracks and judges. Only what the page states. */
export function parseHackPage(html: string): HackPage {
  const $ = cheerio.load(html);
  const sponsors: HackSponsor[] = [];
  let tier: string | null = null;
  $('#sponsor-tiles').first().children().each((_, el) => {
    const $el = $(el);
    if (el.tagName === 'h5') { tier = clean($el.text()).replace(/\s*sponsors?$/i, '') || null; return; }
    const img = el.tagName === 'img' ? $el : $el.find('img.sponsor_logo_img').first();
    const name = clean(img.attr('alt') ?? '');
    if (name && !sponsors.some((s) => s.name === name)) sponsors.push({ name, tier, url: el.tagName === 'a' ? ($el.attr('href') ?? null) : null, logoUrl: abs(img.attr('src')) });
  });
  const prizes: HackPrize[] = [];
  $('#prizes .prize, .prize[id^="prize_"]').each((_, el) => {
    const p = $(el);
    const title = clean(p.find('.prize-title').first().text());
    if (!title || prizes.some((x) => x.name === title)) return;
    const w = clean(p.find('.prize-winners').first().text()).match(/(\d+)/);
    prizes.push({ name: title, value: clean(p.find('.prize-value').first().text()) || null, winners: w ? Number(w[1]) : null, text: clean(p.find('.prize-content p').map((_, x) => $(x).text()).get().join(' ')).slice(0, 400) || null, sponsored: /^\[sponsored\]/i.test(title) });
  });
  const judges: HackJudge[] = $('#judges .challenge_judge').map((_, el) => {
    const j = $(el); const name = clean(j.find('strong').first().text());
    return name ? { name, title: clean(j.find('i').first().text()) || null } : null;
  }).get().filter(Boolean);
  const body = clean($('body').text());
  const pm = body.match(/Participants\s*\((\d[\d,]*)\)/);
  const pin = $('.info-with-icon:has(.fa-map-marker-alt) .info').first();
  const info = clean(pin.text()) || null;
  let address: string | null = null;
  try { const q = new URL(pin.find('a').attr('href') ?? '').searchParams.get('q'); address = q ? clean(q) : null; } catch { /* no map link */ }
  const dates = body.match(/([A-Z][a-z]{2,8} \d{1,2}(?:\s*[–-]\s*(?:[A-Z][a-z]{2,8} )?\d{1,2})?,\s*\d{4})/);
  const place = info;
  return {
    venueText: place, address, dates: dates?.[1] ?? null, tagline: clean($('#introduction .tagline, #challenge-header .tagline, h1 + p').first().text()) || null,
    participants: pm ? Number(pm[1].replace(/,/g, '')) : null, inPerson: place ? !/^(online|virtual)/i.test(place) : null,
    sponsors, prizes, judges, themes: $('.theme-label').map((_, e) => clean($(e).text())).get().filter(Boolean),
  };
}

export interface GalleryCard { slug: string; name: string; tagline: string | null; winner: boolean; awards: string[]; team: { username: string; name: string; photoUrl: string | null }[]; thumb: string | null }

/** One project-gallery page: every project card with its team and the prizes it won. */
export function parseGalleryCards(html: string): { cards: GalleryCard[]; hasNext: boolean } {
  const $ = cheerio.load(html);
  const cards: GalleryCard[] = [];
  $('.gallery-item').each((_, el) => {
    const c = $(el);
    const href = c.find('a.link-to-software').first().attr('href') ?? '';
    const slug = href.match(/\/software\/([^/?#]+)/)?.[1];
    const name = clean(c.find('h5').first().text());
    if (!slug || !name) return;
    let awards: string[] = [];
    c.find('script[type="application/ld+json"]').each((_, s) => { try { const j = JSON.parse($(s).html() ?? ''); awards = awards.concat(([] as string[]).concat(j?.award ?? [])); } catch { /* ignore */ } });
    const team = c.find('.members .user-profile-link').map((_, m) => {
      const u = ($(m).attr('data-url') ?? '').match(/devpost\.com\/([^/?#]+)\/?$/)?.[1];
      const img = $(m).find('img').first(); const photo = abs(img.attr('src'));
      return u ? { username: u, name: clean(img.attr('alt') ?? '') || u, photoUrl: photo && !/no-avatar/.test(photo) ? photo : null } : null;
    }).get().filter(Boolean) as GalleryCard['team'];
    cards.push({ slug, name, tagline: clean(c.find('.tagline').first().text()) || null, winner: c.find('img.winner').length > 0 || awards.length > 0, awards: awards.map(clean), team, thumb: abs(c.find('img.software_thumbnail_image').attr('src')) });
  });
  return { cards, hasNext: $('a[rel="next"]').length > 0 };
}

export interface ProjectExtra { builtWith: string[]; links: { url: string; host: string }[] }

/** A project page: its Built With tags and the "Try it out" links (repo, demo, video). */
export function parseProjectExtra(html: string): ProjectExtra {
  const $ = cheerio.load(html);
  const builtWith = [...new Set($('#built-with .cp-tag').map((_, e) => clean($(e).text()).toLowerCase()).get().filter(Boolean))].slice(0, 40);
  const links = $('[data-role="software-urls"] a[href]').map((_, a) => {
    const url = $(a).attr('href')!; let host = ''; try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
    return /^https?:/.test(url) ? { url, host } : null;
  }).get().filter(Boolean) as ProjectExtra['links'];
  return { builtWith, links: links.slice(0, 12) };
}

/** Plain technology key for matching ("Node.js", "nodejs" and "node-js" are one). */
export const techKey = (t: string) => t.toLowerCase().replace(/\.js$/, 'js').replace(/[^a-z0-9+#]+/g, '');
