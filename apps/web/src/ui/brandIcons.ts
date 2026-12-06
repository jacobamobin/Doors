/**
 * The brand icons' data (path on a 24-unit grid and official colour), shared by the React marks (ui/brands) and the
 * landing canvas (ui/landingArt). simple-icons for every brand it ships; LinkedIn's official mark kept here.
 */
import {
  siDevpost, siGithub, siGmail, siImessage, siInstagram, siMedium, siMeetup, siTiktok, siX, siYoutube,
} from 'simple-icons';

/** The official LinkedIn "in" mark (removed from simple-icons at LinkedIn's request), on the same 24-unit grid. */
export const LINKEDIN = {
  hex: '0A66C2',
  path: 'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z',
};

export type Icon = { hex: string; path: string };

/** each brand's icon: its path on a 24-unit grid and its official colour */
export const ICONS: Record<string, Icon> = {
  linkedin: LINKEDIN, github: siGithub, devpost: siDevpost, x: siX, instagram: siInstagram, tiktok: siTiktok,
  youtube: siYoutube, medium: siMedium, meetup: siMeetup, imessage: siImessage, gmail: siGmail,
};

/** core site keys and tile names to a mark */
const KEY: Record<string, string> = {
  linkedin: 'linkedin', github: 'github', devpost: 'devpost', x: 'x', twitter: 'x', instagram: 'instagram',
  tiktok: 'tiktok', youtube: 'youtube', medium: 'medium', meetup: 'meetup', imessage: 'imessage', gmail: 'gmail',
  web: 'web', google: 'web', search: 'web', 'the web': 'web',
};
/** hosts (and their subdomains) to a mark */
const HOSTS: [string, string][] = [
  ['linkedin.com', 'linkedin'], ['github.com', 'github'], ['github.io', 'github'], ['devpost.com', 'devpost'],
  ['x.com', 'x'], ['twitter.com', 'x'], ['instagram.com', 'instagram'], ['tiktok.com', 'tiktok'],
  ['youtube.com', 'youtube'], ['youtu.be', 'youtube'], ['medium.com', 'medium'], ['meetup.com', 'meetup'],
  ['gmail.com', 'gmail'], ['google.com', 'web'],
];

export function brandKey(nameOrHost: string | null | undefined): string | null {
  if (!nameOrHost) return null;
  const k = nameOrHost.toLowerCase().replace(/^www\./, '');
  if (KEY[k]) return KEY[k];
  for (const [h, b] of HOSTS) if (k === h || k.endsWith(`.${h}`)) return b;
  return null;
}

const GLOBE_SVG = '<g fill="none" stroke="#6b6b76" stroke-width="1.6"><circle cx="12" cy="12" r="8.6"/><ellipse cx="12" cy="12" rx="3.9" ry="8.6"/><path d="M3.6 9.2h16.8M3.6 14.8h16.8"/></g>';

/** the brand's icon as an image URL (an inline SVG data URI) for <img> and canvas, or null when it has none */
export function brandIconSrc(nameOrHost: string | null | undefined): string | null {
  const k = brandKey(nameOrHost);
  if (!k) return null;
  const body = k === 'web' ? GLOBE_SVG : `<path d="${ICONS[k].path}" fill="#${ICONS[k].hex}"/>`;
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24">${body}</svg>`)}`;
}
