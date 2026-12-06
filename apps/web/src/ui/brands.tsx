/**
 * Brand marks for the sites people and pages come from: the official icons from simple-icons (each brand's own
 * glyph on a 24-unit grid, in its official colour), plus the official LinkedIn mark kept here because
 * simple-icons no longer ships it. Generic web pages get a neutral globe, never another brand's mark (Google
 * included). Sites with no mark here use their own favicon through the /portrait proxy, with a letter only when
 * that fails too.
 */
import type { ReactNode } from 'react';
import { brandKey, ICONS } from './brandIcons';

export { brandKey };

// generic web pages: a neutral globe, never another brand's mark
const GLOBE = (
  <g fill="none" stroke="#6b6b76" strokeWidth="1.6">
    <circle cx="12" cy="12" r="8.6" />
    <ellipse cx="12" cy="12" rx="3.9" ry="8.6" />
    <path d="M3.6 9.2h16.8M3.6 14.8h16.8" />
  </g>
);

/** the mark as SVG children on a 24-unit grid (for use inside another svg), or null */
export function brandPaths(nameOrHost: string | null | undefined): ReactNode | null {
  const k = brandKey(nameOrHost);
  if (!k) return null;
  if (k === 'web') return GLOBE;
  const i = ICONS[k];
  return <path d={i.path} fill={`#${i.hex}`} />;
}

/** a brand's glyph in one ink (currentColor), for monochrome rows; null when there is none */
export function BrandGlyph({ brand, size = 14, className }: { brand: string; size?: number; className?: string }) {
  const i = ICONS[brand];
  if (!i) return null;
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden><path d={i.path} fill="currentColor" /></svg>;
}

/** the mark as its own inline svg, or null when the site has none (then use its favicon) */
export function BrandMark({ site, size = 16, className }: { site: string | null | undefined; size?: number; className?: string }) {
  const p = brandPaths(site);
  if (!p) return null;
  return <svg className={className} width={size} height={size} viewBox="0 0 24 24" aria-hidden>{p}</svg>;
}
