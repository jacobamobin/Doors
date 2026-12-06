'use client';
/**
 * The sources view, in the launch sequence's ring style: your photo in the centre; around it a ring of the sites
 * read, each a logo tile with its page count (your own Devpost, GitHub, LinkedIn, Instagram and TikTok always
 * there, with what the rows say about each); beyond each tile, in its own arc, its pages as small dots that light
 * as they are read (memory colour for pages recalled from memory, grey outline for pages that could not be read);
 * and on the outer ring the people found, as their photos. Short soft spokes only. Everything is the session's
 * own rows.
 */
import { useEffect, useMemo, useState } from 'react';
import { useRooms } from '@/state/store';
import { portraitSrc, initials } from '@/world/atlas';
import { loadImage } from '../images';
import { ownProfiles, PROFILE_WORDS, type ProfileState } from '../profiles';
import type { SwarmAgent } from './data';
import type { Track } from './Swarm';
import { iconSrc } from './Cloud';

const C = 400;
const YOU_R = 58;
const TILE_R = 156;
const TILE = 62;
const DOT0 = 226;
const DOT_STEP = 13;
const DOT_MAX = 336;
const FACE_R = 374;
const OWN = ['Devpost', 'GitHub', 'LinkedIn', 'Instagram', 'TikTok'] as const;
const HOSTS: Record<string, string> = { Devpost: 'devpost.com', GitHub: 'github.com', LinkedIn: 'linkedin.com', Instagram: 'instagram.com', TikTok: 'tiktok.com', Luma: 'lu.ma', Eventbrite: 'eventbrite.com' };

function useImg(src: string | null): string | null {
  const [ok, setOk] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setOk(null);
    if (src) loadImage(src, true).then((img) => live && setOk(img ? src : null));
    return () => { live = false; };
  }, [src]);
  return ok;
}

interface Site { site: string; host: string; pages: SwarmAgent[]; own: ProfileState | null }

/** dots for one site's arc: rows of arcs outward from DOT0, as many as fit */
function arcDots(n: number, a0: number, span: number) {
  const out: { x: number; y: number }[] = [];
  for (let r = DOT0; r <= DOT_MAX && out.length < n; r += DOT_STEP) {
    const fit = Math.max(1, Math.floor((span * r) / DOT_STEP));
    const take = Math.min(fit, n - out.length);
    for (let i = 0; i < take; i++) {
      const a = a0 + span * ((i + 0.5) / fit) + (fit > take ? (span * (fit - take)) / (2 * fit) : 0);
      out.push({ x: C + Math.cos(a) * r, y: C + Math.sin(a) * r });
    }
  }
  return out;
}

function Tile({ s, x, y, live }: { s: Site; x: number; y: number; live: number }) {
  const icon = useImg(iconSrc(s.host));
  const done = s.pages.filter((a) => a.status === 'done' || a.status === 'cached').length;
  const word = s.pages.length ? null : s.own ? PROFILE_WORDS[s.own] : null;
  return (
    <g className={`sr-tile ${s.pages.length ? '' : 'empty'} ${live ? 'live' : ''}`} transform={`translate(${x} ${y})`}>
      <rect x={-TILE / 2} y={-TILE / 2} width={TILE} height={TILE} rx={18} className="sr-tile-bg" />
      {icon ? <image href={icon} x={-15} y={-22} width={30} height={30} /> : <text y={-2} textAnchor="middle" className="sr-tile-l">{s.site.charAt(0)}</text>}
      <text y={22} textAnchor="middle" className="sr-tile-n tnum">{s.pages.length ? done : '–'}</text>
      <text y={TILE / 2 + 16} textAnchor="middle" className="sr-tile-s">{s.site}</text>
      {word && <text y={TILE / 2 + 30} textAnchor="middle" className="sr-tile-w">{word}</text>}
    </g>
  );
}

function Face({ url, name, x, y, i }: { url: string; name: string; x: number; y: number; i: number }) {
  const src = useImg(portraitSrc(url, 128));
  if (!src) return null;
  return (
    <g className="sr-face" style={{ ['--i' as string]: i, transformOrigin: `${x}px ${y}px` }}>
      <clipPath id={`srf${i}`}><circle cx={x} cy={y} r={15} /></clipPath>
      <circle cx={x} cy={y} r={17} className="sr-face-ring" />
      <image href={src} x={x - 15} y={y - 15} width={30} height={30} clipPath={`url(#srf${i})`} preserveAspectRatio="xMidYMid slice"><title>{name}</title></image>
    </g>
  );
}

export function SourceRings({ agents, tracks, now }: { agents: SwarmAgent[]; tracks: Map<string, Track>; now: number }) {
  const graph = useRooms((s) => s.graph);
  const picked = useRooms((s) => s.picked);
  const name = useRooms((s) => s.name);
  const me = graph ? graph.people[graph.meId] : null;
  const you = useImg(portraitSrc(picked?.photoUrl ?? me?.photoUrl ?? null, 192));
  const own = useMemo(() => ownProfiles(agents, { Devpost: picked?.devpost ?? me?.devpost, GitHub: picked?.github ?? me?.github, Instagram: me?.instagram }), [agents, picked, me]);
  const pages = agents.filter((a) => a.url || a.title);
  const sites = useMemo<Site[]>(() => {
    const by = new Map<string, SwarmAgent[]>();
    for (const a of pages) (by.get(a.source) ?? by.set(a.source, []).get(a.source)!).push(a);
    const list: Site[] = OWN.map((s) => ({ site: s, host: HOSTS[s], pages: by.get(s) ?? [], own: own.find((p) => p.site === s)?.state ?? null }));
    const rest = [...by].filter(([s]) => !(OWN as readonly string[]).includes(s)).sort((a, b) => b[1].length - a[1].length);
    // the biggest other sites get their own tile; the remainder share one "Web" tile
    const named = rest.slice(0, 3), other = rest.slice(3).flatMap(([, as]) => as);
    for (const [s, as] of named) list.push({ site: s, host: HOSTS[s] ?? as.find((a) => a.host)?.host ?? s.toLowerCase(), pages: as, own: null });
    if (other.length) list.push({ site: 'Web', host: 'google.com', pages: other, own: null });
    return list;
  }, [pages, own]);
  const K = sites.length;
  const span = (2 * Math.PI) / K;
  const people = graph ? Object.values(graph.people).filter((q) => q.id !== graph.meId && q.photoUrl).slice(0, 24) : [];
  return (
    <svg className="sr" viewBox="0 0 800 800" role="img" aria-label={`Pages read from ${sites.filter((s) => s.pages.length).length} sites`}>
      <circle cx={C} cy={C} r={TILE_R} className="sr-guide" />
      <circle cx={C} cy={C} r={FACE_R} className="sr-guide" />
      {sites.map((s, i) => {
        const mid = -Math.PI / 2 + i * span;
        const dots = arcDots(s.pages.length, mid - span / 2 + 0.06, span - 0.12);
        const live = s.pages.filter((a) => a.status === 'running' || a.status === 'extracting').length;
        return (
          <g key={s.site}>
            <line x1={C + Math.cos(mid) * (YOU_R + 10)} y1={C + Math.sin(mid) * (YOU_R + 10)} x2={C + Math.cos(mid) * (TILE_R - TILE / 2 - 6)} y2={C + Math.sin(mid) * (TILE_R - TILE / 2 - 6)} className={`sr-spoke ${live ? 'live' : s.pages.length ? 'on' : ''}`} />
            {s.pages.slice(0, dots.length).map((a, j) => {
              const tr = tracks.get(a.id);
              if (tr && tr.launch > now) return null;
              const st = a.status === 'cached' ? 'mem' : a.status === 'running' || a.status === 'extracting' ? 'live' : a.status === 'failed' ? 'failed' : a.status === 'done' ? 'done' : 'wait';
              return <circle key={a.id} cx={dots[j].x} cy={dots[j].y} r={4.2} className={`sr-dot d-${st}`} style={{ transformOrigin: `${dots[j].x}px ${dots[j].y}px` }}><title>{a.title ?? a.url ?? a.source}</title></circle>;
            })}
            {s.pages.length > dots.length && <text x={C + Math.cos(mid) * (DOT_MAX + 12)} y={C + Math.sin(mid) * (DOT_MAX + 12) + 4} textAnchor="middle" className="sr-more tnum">+{s.pages.length - dots.length}</text>}
            <Tile s={s} x={C + Math.cos(mid) * TILE_R} y={C + Math.sin(mid) * TILE_R} live={live} />
          </g>
        );
      })}
      {people.map((q, i) => {
        const a = -Math.PI / 2 + span / 2 + (2 * Math.PI * i) / Math.max(people.length, 12);
        return <Face key={q.id} url={q.photoUrl!} name={q.name} x={C + Math.cos(a) * FACE_R} y={C + Math.sin(a) * FACE_R} i={i} />;
      })}
      <clipPath id="sryou"><circle cx={C} cy={C} r={YOU_R} /></clipPath>
      <circle cx={C} cy={C} r={YOU_R + 8} className="sr-you-halo" />
      <circle cx={C} cy={C} r={YOU_R + 3} className="sr-you-rim" />
      {you ? <image href={you} x={C - YOU_R} y={C - YOU_R} width={YOU_R * 2} height={YOU_R * 2} clipPath="url(#sryou)" preserveAspectRatio="xMidYMid slice" />
        : <><circle cx={C} cy={C} r={YOU_R} className="sr-you-bg" /><text x={C} y={C + 12} textAnchor="middle" className="sr-you-t">{initials(name || 'You')}</text></>}
    </svg>
  );
}
