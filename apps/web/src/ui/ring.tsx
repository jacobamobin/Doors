'use client';
/**
 * The sources ring's visual language, for the panels and cards around it: a site as a square logo tile with its
 * number (or one word when there is no number), and people as their faces in rings. Few words; every number is
 * the caller's own data, and a tile with neither a number nor a word shows the logo alone.
 */
import type { ReactNode } from 'react';
import { SiteLogo } from './SiteLogo';
import { Avatar } from './Avatar';

const TLD = /^(com|org|net|io|co|ca|ai|dev|app|xyz|me|so|gg|tech|info|us|uk|edu|gov|example|ma)$/i;
/** a site's short name for a tile label: "stan-hq.example.com" -> "Stan HQ", "distillery-district.ca" -> "Distillery District"; names that are not domains pass through */
/** well-known sites by their own spelling */
const KNOWN: Record<string, string> = { github: 'GitHub', linkedin: 'LinkedIn', youtube: 'YouTube', tiktok: 'TikTok', devpost: 'Devpost', instagram: 'Instagram', luma: 'Luma', lu: 'Luma', x: 'X', twitter: 'X', medium: 'Medium', eventbrite: 'Eventbrite', meetup: 'Meetup' };
export function siteName(site: string): string {
  if (!/^[\w-]+(\.[\w-]+)+$/.test(site)) return site;
  const labels = site.toLowerCase().replace(/^www\./, '').split('.').filter((l) => !TLD.test(l));
  const core = labels[labels.length - 1] ?? site.split('.')[0];
  if (KNOWN[core]) return KNOWN[core];
  return core.split(/[-_]+/).filter(Boolean).map((w) => (w.length <= 2 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ');
}

export function LogoTile({ site, host, n, word, unit, dim = false, live = false, href, title, i = 0 }: {
  site: string; host?: string | null; n?: number | null; word?: string | null; unit?: string | null; dim?: boolean; live?: boolean; href?: string | null; title?: string; i?: number;
}) {
  const body = (
    <>
      <span className="rt-box">
        <SiteLogo site={site} host={host} size={20} className="rt-ic" />
        {n != null && n > 0 && <b className="rt-n tnum">{n.toLocaleString('en-CA')}</b>}
      </span>
      <span className="rt-nm">{siteName(site)}</span>
      {n != null && n > 0 ? unit && <span className="rt-w">{unit}</span> : word && <span className="rt-w">{word}</span>}
    </>
  );
  const cls = `rt ${dim ? 'dim' : ''} ${live ? 'live' : ''}`;
  const style = { ['--i' as string]: i };
  const t = title ?? `${site}${n ? `: ${n}${unit ? ` ${unit}` : ''}` : word ? `: ${word}` : ''}`;
  return <li className={cls} style={style} title={t}>{href ? <a className="rt-a" href={href} target="_blank" rel="noreferrer" aria-label={`${t} (opens in a new tab)`}>{body}</a> : body}</li>;
}

/** faces in rings, overlapped, with the rest as a count (the count is the caller's total, never a guess) */
export function Faces({ people, total, size = 26, max = 8, onOpen }: {
  people: { id: string; name: string; photoUrl: string | null }[]; total?: number | null; size?: number; max?: number; onOpen?: (id: string) => void;
}) {
  const shown = people.slice(0, max);
  const rest = (total ?? people.length) - shown.length;
  if (!shown.length) return null;
  return (
    <span className="rt-faces" style={{ ['--fs' as string]: `${size}px` }}>
      {shown.map((p) => (
        <span key={p.id} className="rt-face" title={p.name}>
          <Avatar name={p.name} photoUrl={p.photoUrl} size={size} onClick={onOpen ? () => onOpen(p.id) : undefined} />
        </span>
      ))}
      {rest > 0 && <span className="rt-more tnum">+{rest.toLocaleString('en-CA')}</span>}
    </span>
  );
}

export const TileRow = ({ children, label, style }: { children: ReactNode; label?: string; style?: React.CSSProperties }) => <ul className="rt-row" aria-label={label} style={style}>{children}</ul>;
