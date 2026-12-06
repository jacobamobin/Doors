'use client';
/**
 * A person page's header in the sources ring's style: their photo in the centre, their profiles as logo tiles
 * on the inner ring (each a link to the page), and the people they work with as faces on the outer ring (each
 * opens that person). Only what the person's own data has; a ring with nothing on it is not drawn.
 */
import { useId } from 'react';
import { portraitSrc, initials } from '@/world/atlas';
import { useImg } from './useImg';
import { brandPaths } from './brands';
import { hostFor } from './SiteLogo';
import { iconSrc } from './swarm/Cloud';
import { visibleName } from './format';

const W = 204, C = W / 2, ME = 36, IN = 58, OUT = 86, T = 28, F = 13;

export type RingSite = { url: string; site: string; host: string | null; title: string };
export type RingPerson = { id: string; name: string; photo: string | null };

function SiteTile({ s, x, y, i }: { s: RingSite; x: number; y: number; i: number }) {
  const h = s.host ?? hostFor(s.site);
  const mark = brandPaths(h) ?? brandPaths(s.site);
  const icon = useImg(mark || !h ? null : iconSrc(h));
  return (
    <a href={s.url} target="_blank" rel="noreferrer" className="pr-tile" style={{ ['--i' as string]: i }} aria-label={`${s.title} (opens in a new tab)`}>
      <title>{s.title}</title>
      <rect x={x - T / 2} y={y - T / 2} width={T} height={T} rx={8} className="pr-tile-bg" />
      {mark ? <svg x={x - 9} y={y - 9} width={18} height={18} viewBox="0 0 24 24">{mark}</svg>
        : icon ? <image href={icon} x={x - 9} y={y - 9} width={18} height={18} />
        : <text x={x} y={y + 5} textAnchor="middle" className="pr-tile-l">{s.site.charAt(0).toUpperCase()}</text>}
    </a>
  );
}

function Face({ p, x, y, i, uid, onOpen }: { p: RingPerson; x: number; y: number; i: number; uid: string; onOpen: (id: string) => void }) {
  const clip = `${uid}f${i}`;
  const src = useImg(portraitSrc(p.photo, 96));
  return (
    <g className="pr-face" style={{ ['--i' as string]: i }} role="button" tabIndex={0} aria-label={`Open ${p.name}`}
      onClick={() => onOpen(p.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(p.id); } }}>
      <title>{p.name}</title>
      <clipPath id={clip}><circle cx={x} cy={y} r={F} /></clipPath>
      <circle cx={x} cy={y} r={F + 1.5} className="pr-face-ring" />
      {src ? <image href={src} x={x - F} y={y - F} width={F * 2} height={F * 2} clipPath={`url(#${clip})`} preserveAspectRatio="xMidYMid slice" />
        : <text x={x} y={y + 4} textAnchor="middle" className="pr-face-t">{initials(p.name)}</text>}
    </g>
  );
}

export function PersonRing({ name, photo, tone, sites, people, onOpen }: { name: string; photo: string | null; tone?: string; sites: RingSite[]; people: RingPerson[]; onOpen: (id: string) => void }) {
  const me = useImg(portraitSrc(photo, 192));
  const uid = `pr${useId().replace(/[^\w-]/g, '')}`;
  const ss = sites.slice(0, 8);
  // the outer ring only when it can read as a ring (three faces or more)
  const all = people.filter((p) => visibleName(p.name));
  const ps = all.length >= 3 ? all.slice(0, 14) : [];
  // tiles across the top of the inner ring; faces around the outer ring, starting at the bottom
  const tileAt = (k: number) => { const span = Math.min(Math.PI * 1.4, (ss.length - 1) * 0.62); const a = -Math.PI / 2 - span / 2 + (ss.length > 1 ? (span * k) / (ss.length - 1) : span / 2); return { x: C + Math.cos(a) * IN, y: C + Math.sin(a) * IN }; };
  // side by side along the ring's lower arc, centred at the bottom, spreading round as there are more of them
  const faceAt = (k: number) => { const step = Math.min((2 * Math.PI) / ps.length, 0.42); const a = Math.PI / 2 + (k - (ps.length - 1) / 2) * step; return { x: C + Math.cos(a) * OUT, y: C + Math.sin(a) * OUT }; };
  return (
    <svg className={`pr ${tone ? `t-${tone}` : ''}`} viewBox={`0 0 ${W} ${W}`} width={W} height={W} role="group" aria-label={`${name}: ${ss.length} profiles, ${ps.length} people they work with`}>
      {ss.length > 0 && <circle cx={C} cy={C} r={IN} className="pr-guide" />}
      {ps.length > 0 && <circle cx={C} cy={C} r={OUT} className="pr-guide" />}
      {ps.map((p, k) => { const { x, y } = faceAt(k); return <Face key={p.id} p={p} x={x} y={y} i={k} uid={uid} onOpen={onOpen} />; })}
      {ss.map((s, k) => { const { x, y } = tileAt(k); return <SiteTile key={s.url} s={s} x={x} y={y} i={k} />; })}
      <clipPath id={`${uid}me`}><circle cx={C} cy={C} r={ME} /></clipPath>
      <circle cx={C} cy={C} r={ME + 3} className="pr-me-rim" />
      {me ? <image href={me} x={C - ME} y={C - ME} width={ME * 2} height={ME * 2} clipPath={`url(#${uid}me)`} preserveAspectRatio="xMidYMid slice" />
        : <><circle cx={C} cy={C} r={ME} className="pr-me-bg" /><text x={C} y={C + 8} textAnchor="middle" className="pr-me-t">{initials(name)}</text></>}
    </svg>
  );
}
