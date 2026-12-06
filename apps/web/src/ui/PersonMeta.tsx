'use client';
/** A person's quiet line (role or headline, school, location) and the profiles they list, as icons. */
import type { Person } from '@rooms/core';
import { BrandGlyph } from './brands';

type Platform = 'devpost' | 'github' | 'linkedin' | 'x' | 'instagram' | 'site';
const LABEL: Record<Platform, string> = { devpost: 'Devpost', github: 'GitHub', linkedin: 'LinkedIn', x: 'X', instagram: 'Instagram', site: 'Website' };
const ORDER: Platform[] = ['linkedin', 'github', 'devpost', 'x', 'instagram', 'site'];

/** "Software Engineer at Shopify · University of Toronto · Toronto", whatever of it is known. */
export function metaLine(p: Person): string {
  const parts = [p.role ?? p.publicRole ?? p.headline ?? null, p.school ?? null, p.location ?? null]
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter(Boolean);
  // a headline often already says the school or the city: never the same words twice
  const out: string[] = [];
  for (const s of parts) if (!out.some((o) => o.toLowerCase().includes(s.toLowerCase()))) out.push(s);
  return out.join(' · ');
}

/** The person's own profiles: `links` when the data has them, else the handles on the record. */
export function linksOf(p: Person): { platform: Platform; url: string }[] {
  const given = Array.isArray(p.links) ? p.links.filter((l) => l && typeof l.url === 'string' && /^https?:\/\//.test(l.url) && l.platform in LABEL) : [];
  const out = new Map<Platform, string>();
  for (const l of given) if (!out.has(l.platform)) out.set(l.platform, l.url);
  if (!out.has('devpost') && p.devpost) out.set('devpost', `https://devpost.com/${p.devpost}`);
  if (!out.has('github') && p.github) out.set('github', `https://github.com/${p.github}`);
  if (!out.has('x') && p.x) out.set('x', `https://x.com/${p.x}`);
  if (!out.has('instagram') && p.instagram) out.set('instagram', `https://instagram.com/${p.instagram}`);
  if (!out.has('site') && p.site && /^https?:\/\//.test(p.site)) out.set('site', p.site);
  return ORDER.filter((k) => out.has(k)).map((k) => ({ platform: k, url: out.get(k)! }));
}

function Icon({ p }: { p: Platform }) {
  if (p !== 'site') return <BrandGlyph brand={p} size={13} />;
  return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden><circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.3" /><path d="M1.8 8h12.4M8 1.8c1.8 1.8 2.6 3.9 2.6 6.2S9.8 12.4 8 14.2M8 1.8C6.2 3.6 5.4 5.7 5.4 8s.8 4.4 2.6 6.2" stroke="currentColor" strokeWidth="1.1" /></svg>;
}

/** A row of the person's profile icons (opens each in a new tab). */
export function LinkIcons({ p, max = 6 }: { p: Person; max?: number }) {
  const ls = linksOf(p).slice(0, max);
  if (!ls.length) return null;
  return (
    <span className="plinks">
      {ls.map((l) => (
        <a key={l.platform} href={l.url} target="_blank" rel="noreferrer" title={`${LABEL[l.platform]}: ${l.url.replace(/^https?:\/\/(www\.)?/, '')}`} aria-label={LABEL[l.platform]} onPointerDown={(e) => e.stopPropagation()}>
          <Icon p={l.platform} />
        </a>
      ))}
    </span>
  );
}
