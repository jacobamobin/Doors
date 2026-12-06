'use client';
/**
 * A site's logo for any tile or chip: the official brand icon for the sites that have one (ui/brands), else the site's
 * own favicon through the /portrait proxy, else its first letter (only when both fail).
 */
import { brandPaths } from './brands';
import { useImg } from './useImg';

const HOSTS: Record<string, string> = {
  devpost: 'devpost.com', github: 'github.com', linkedin: 'linkedin.com', instagram: 'instagram.com', tiktok: 'tiktok.com',
  luma: 'lu.ma', eventbrite: 'eventbrite.com', x: 'x.com', twitter: 'x.com', youtube: 'youtube.com', medium: 'medium.com', google: 'google.com',
};
/** a site name ("LinkedIn"), core key ("linkedin") or host ("www.linkedin.com") to a host, or null */
export function hostFor(site: string | null | undefined): string | null {
  if (!site) return null;
  const k = site.toLowerCase().replace(/^www\./, '');
  if (HOSTS[k]) return HOSTS[k];
  return /^[\w-]+(\.[\w-]+)+$/.test(k) ? k : null;
}
const favicon = (host: string) => `/portrait?u=${encodeURIComponent(`https://${host}/favicon.ico`)}&s=64`;

export function SiteLogo({ site, host, size = 16, className = 'slogo' }: { site: string; host?: string | null; size?: number; className?: string }) {
  const h = host ?? hostFor(site);
  const mark = brandPaths(h) ?? brandPaths(site);
  const src = useImg(!mark && h ? favicon(h) : null);
  return (
    <span className={className} aria-hidden>
      {mark ? <svg width={size} height={size} viewBox="0 0 24 24">{mark}</svg>
        : src ? <img src={src} alt="" width={size} height={size} />
        : <i>{(site || h || '?').charAt(0).toUpperCase()}</i>}
    </span>
  );
}
