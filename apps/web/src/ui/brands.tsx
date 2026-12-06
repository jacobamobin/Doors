/**
 * Small brand marks for the sites whose favicon cannot be fetched (LinkedIn answers bots with nothing) or reads
 * poorly at tile size. Our own simplified drawings on a 24-unit grid, in each brand's solid colour (no
 * gradients); every other site uses its own favicon through the /portrait proxy, with a letter only when that
 * fails too.
 */
import type { ReactNode } from 'react';

type Mark = () => ReactNode;

const MARKS: Record<string, Mark> = {
  linkedin: () => (
    <>
      <rect width="24" height="24" rx="4" fill="#0A66C2" />
      <circle cx="6.6" cy="6.4" r="1.9" fill="#fff" />
      <rect x="4.9" y="9.6" width="3.4" height="9.6" fill="#fff" />
      <path d="M10.6 9.6h3.2v1.4c.5-.9 1.7-1.7 3.3-1.7 2.9 0 3.5 1.9 3.5 4.3v5.6h-3.3v-5c0-1.2-.1-2.4-1.6-2.4s-1.8 1.1-1.8 2.3v5.1h-3.3z" fill="#fff" />
    </>
  ),
  x: () => (
    <>
      <rect width="24" height="24" rx="5" fill="#000" />
      <path d="M6.5 5.5h3.2l7.8 13h-3.2z" fill="#fff" />
      <path d="M17.2 5.5 7 18.5" stroke="#fff" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  instagram: () => (
    <>
      <rect x="3" y="3" width="18" height="18" rx="5.2" fill="none" stroke="#D62976" strokeWidth="2" />
      <circle cx="12" cy="12" r="4.1" fill="none" stroke="#D62976" strokeWidth="2" />
      <circle cx="17.1" cy="6.9" r="1.2" fill="#D62976" />
    </>
  ),
  youtube: () => (
    <>
      <rect x="1" y="5" width="22" height="14" rx="4" fill="#FF0000" />
      <path d="M10 9v6l5.2-3z" fill="#fff" />
    </>
  ),
  imessage: () => (
    <>
      <rect width="24" height="24" rx="5.5" fill="#34C759" />
      <path d="M12 5.2c-4.3 0-7.6 2.7-7.6 6.1 0 1.9 1 3.6 2.7 4.7-.2 1-.8 2-1.6 2.6 1.6.1 3-.5 4-1.4.8.2 1.6.3 2.5.3 4.3 0 7.6-2.8 7.6-6.2S16.3 5.2 12 5.2z" fill="#fff" />
    </>
  ),
  gmail: () => (
    <>
      <rect x="2" y="5" width="20" height="14" rx="2.2" fill="#fff" stroke="rgba(20,20,30,0.16)" />
      <path d="M3.6 6.8 12 13l8.4-6.2" fill="none" stroke="#EA4335" strokeWidth="2" strokeLinejoin="round" />
    </>
  ),
  medium: () => (
    <>
      <ellipse cx="7.2" cy="12" rx="5.6" ry="5.6" fill="#000" />
      <ellipse cx="16.2" cy="12" rx="2.8" ry="5.3" fill="#000" />
      <ellipse cx="21.3" cy="12" rx="1.05" ry="4.7" fill="#000" />
    </>
  ),
  // generic web pages: a neutral globe, never another brand's mark
  web: () => (
    <g fill="none" stroke="#6b6b76" strokeWidth="1.6">
      <circle cx="12" cy="12" r="8.6" />
      <ellipse cx="12" cy="12" rx="3.9" ry="8.6" />
      <path d="M3.6 9.2h16.8M3.6 14.8h16.8" />
    </g>
  ),
};

/** core site keys, tile names and hosts to a mark */
const KEY: Record<string, string> = {
  linkedin: 'linkedin', 'linkedin.com': 'linkedin',
  x: 'x', twitter: 'x', 'x.com': 'x', 'twitter.com': 'x',
  instagram: 'instagram', 'instagram.com': 'instagram',
  youtube: 'youtube', 'youtube.com': 'youtube', 'youtu.be': 'youtube',
  medium: 'medium', 'medium.com': 'medium',
  imessage: 'imessage', gmail: 'gmail', 'gmail.com': 'gmail',
  web: 'web',
};

export function brandKey(nameOrHost: string | null | undefined): string | null {
  if (!nameOrHost) return null;
  const k = nameOrHost.toLowerCase().replace(/^www\./, '');
  return KEY[k] ?? (k.endsWith('.medium.com') ? 'medium' : null);
}

/** the mark as SVG children on a 24-unit grid (for use inside another svg), or null */
export function brandPaths(nameOrHost: string | null | undefined): ReactNode | null {
  const k = brandKey(nameOrHost);
  return k ? MARKS[k]() : null;
}

/** the mark as its own inline svg, or null when the site has none (then use its favicon) */
export function BrandMark({ site, size = 16, className }: { site: string | null | undefined; size?: number; className?: string }) {
  const p = brandPaths(site);
  if (!p) return null;
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden>{p}</svg>;
}
