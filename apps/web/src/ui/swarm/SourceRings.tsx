'use client';
/**
 * The sources view, in the launch sequence's ring style: your photo in the centre; around it a ring of the sites
 * read, each a logo tile with its page count (your own profiles first, only the ones that are yours); beyond each tile, in its own arc, its pages as small dots that light
 * as they are read (a calmer colour for pages fetched from an earlier run, grey outline for pages that could not be read);
 * and on the outer ring the people found, as their photos. Short soft spokes only. Everything is the session's
 * own rows.
 */
import { useMemo } from 'react';
import { useRooms } from '@/state/store';
import { portraitSrc, initials } from '@/world/atlas';
import { useImg } from '../useImg';
import { ownProfiles, profilesFromServer, tileStatus, type ProfileState } from '../profiles';
import type { SwarmAgent, SwarmProfile } from './data';
import { readSites } from './counts';
import type { Track } from './Swarm';
import { iconSrc } from './Cloud';
import { brandPaths } from '../brands';
import { siteName } from '../ring';

const C = 400;
const YOU_R = 58;
const TILE_R = 156;
const TILE = 62;
const DOT0 = 242;
const DOT_STEP = 13;
const DOT_MAX = 336;
const FACE_R = 374;


interface Site { site: string; host: string; pages: SwarmAgent[]; own: ProfileState | null; n: number; unit: 'profiles' | 'pages' }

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

/** a tile's label, short enough never to reach the dots beside it */
/** the site's short name; when even that is long, its first words that fit (never a cut word) */
const short = (t: string) => {
  const n = siteName(t);
  if (n.length <= 14) return n;
  // a long address keeps its last two parts ("blog.some-long-name.dev" -> "some-long-name.dev"), then is cut with an ellipsis
  if (/^[\w-]+(\.[\w-]+)+$/.test(n)) { const two = n.split('.').slice(-2).join('.'); return two.length <= 18 ? two : `${two.slice(0, 17)}…`; }
  let out = '';
  for (const w of n.split(' ')) { if ((out ? out.length + 1 : 0) + w.length > 14) break; out = out ? `${out} ${w}` : w; }
  return out || n.slice(0, 14);
};
const ABSENT: ProfileState[] = ['notlinked', 'unconfirmed', 'none', 'unread'];

function Tile({ s, x, y, live, i }: { s: Site; x: number; y: number; live: number; i: number }) {
  const mark = brandPaths(s.host) ?? brandPaths(s.site);
  const icon = useImg(mark ? null : iconSrc(s.host));
  // the count of what was read there (profiles or pages) with its unit; else one word (Reading), never a bare 0
  const st = tileStatus(s.n, live > 0, s.own);
  const num = st.n != null ? st.n.toLocaleString('en-CA') : null;
  const word = st.n != null ? (st.n === 1 ? s.unit.slice(0, -1) : s.unit) : st.word;
  const dim = !num && !live && (!s.own || ABSENT.includes(s.own) || s.own === 'blocked' || s.own === 'failed');
  return (
    <g className={`sr-tile ${dim ? 'empty' : ''} ${live ? 'live' : ''}`} transform={`translate(${x} ${y})`} style={{ ['--i' as string]: i }}>
      <rect x={-TILE / 2} y={-TILE / 2} width={TILE} height={TILE} rx={16} className="sr-tile-bg" />
      {mark ? <svg x={-14} y={-21} width={28} height={28} viewBox="0 0 24 24">{mark}</svg>
        : icon ? <image href={icon} x={-14} y={-21} width={28} height={28} />
        : <text y={-1} textAnchor="middle" className="sr-tile-l">{s.site.charAt(0).toUpperCase()}</text>}
      {num && <text y={22} textAnchor="middle" className="sr-tile-n tnum">{num}</text>}
      <text y={TILE / 2 + 16} textAnchor="middle" className="sr-tile-s">{short(s.site)}</text>
      {word && <text y={TILE / 2 + 30} textAnchor="middle" className="sr-tile-w">{word}</text>}
    </g>
  );
}

/** a person found: their initials hold the slot until the photo has loaded (never an empty ring) */
function Face({ url, name, x, y, i }: { url: string; name: string; x: number; y: number; i: number }) {
  const src = useImg(portraitSrc(url, 128));
  return (
    <g className="sr-face" style={{ ['--i' as string]: i, transformOrigin: `${x}px ${y}px` }}>
      <clipPath id={`srf${i}`}><circle cx={x} cy={y} r={15} /></clipPath>
      <circle cx={x} cy={y} r={16.5} className="sr-face-ring" />
      {src ? <image href={src} x={x - 15} y={y - 15} width={30} height={30} clipPath={`url(#srf${i})`} preserveAspectRatio="xMidYMid slice" className="sr-face-img"><title>{name}</title></image>
        : <text x={x} y={y + 4} textAnchor="middle" className="sr-face-t">{initials(name)}<title>{name}</title></text>}
    </g>
  );
}

export function SourceRings({ agents, tracks, now, profiles, profilesRead = null }: { agents: SwarmAgent[]; tracks: Map<string, Track>; now: number; profiles?: SwarmProfile[] | null; profilesRead?: Record<string, number> | null }) {
  const graph = useRooms((s) => s.graph);
  const picked = useRooms((s) => s.picked);
  const name = useRooms((s) => s.name);
  const me = graph ? graph.people[graph.meId] : null;
  const you = useImg(portraitSrc(picked?.photoUrl ?? me?.photoUrl ?? null, 192));
  // core's own profile statuses when it sends them; else what the rows say
  const own = useMemo(() => (profiles?.length ? profilesFromServer(profiles) : ownProfiles(agents, { Devpost: picked?.devpost ?? me?.devpost, GitHub: picked?.github ?? me?.github, Instagram: me?.instagram })), [profiles, agents, picked, me]);
  // the same sites and pages every other screen counts (counts.ts): your own profiles that are yours, then the
  // other sites read for you. The biggest other sites get their own tile; the remainder share one "Web" tile.
  const sites = useMemo<Site[]>(() => {
    const all = readSites(agents, own, !!profiles?.length, profilesRead);
    const mine = all.filter((s) => s.own), rest = all.filter((s) => !s.own);
    const list: Site[] = [...mine, ...rest.slice(0, 3)].map((s) => ({ site: s.site, host: s.host, pages: s.pages, own: s.own, n: s.n, unit: s.unit }));
    const other = rest.slice(3).flatMap((s) => s.pages.filter((a) => a.status !== 'failed' && a.status !== 'queued'));
    if (other.length) list.push({ site: 'Web', host: 'web', pages: other, own: null, n: other.filter((a) => a.status === 'done' || a.status === 'cached').length, unit: 'pages' });
    return list;
  }, [agents, own, profiles, profilesRead]);
  const K = Math.max(1, sites.length);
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
              // each dot flies out from its tile to its place, rather than popping in
              const tx = C + Math.cos(mid) * TILE_R - dots[j].x, ty = C + Math.sin(mid) * TILE_R - dots[j].y;
              return <circle key={a.id} cx={dots[j].x} cy={dots[j].y} r={4.2} className={`sr-dot d-${st}`} style={{ ['--fx' as string]: `${tx.toFixed(1)}px`, ['--fy' as string]: `${ty.toFixed(1)}px` }}><title>{a.shortTitle ?? a.title ?? a.url ?? a.source}</title></circle>;
            })}
            {s.pages.length > dots.length && <text x={C + Math.cos(mid) * (DOT_MAX + 12)} y={C + Math.sin(mid) * (DOT_MAX + 12) + 4} textAnchor="middle" className="sr-more tnum">+{s.pages.length - dots.length}</text>}
            <Tile s={s} x={C + Math.cos(mid) * TILE_R} y={C + Math.sin(mid) * TILE_R} live={live} i={i} />
          </g>
        );
      })}
      {people.map((q, i) => {
        const a = -Math.PI / 2 + span / 2 + (2 * Math.PI * i) / Math.max(people.length, 12);
        return <Face key={q.id} url={q.photoUrl!} name={q.name} x={C + Math.cos(a) * FACE_R} y={C + Math.sin(a) * FACE_R} i={i} />;
      })}
      <clipPath id="sryou"><circle cx={C} cy={C} r={YOU_R} /></clipPath>
      <circle cx={C} cy={C} r={YOU_R + 3} className="sr-you-rim" />
      {you ? <image href={you} x={C - YOU_R} y={C - YOU_R} width={YOU_R * 2} height={YOU_R * 2} clipPath="url(#sryou)" preserveAspectRatio="xMidYMid slice" className="sr-you-img" />
        : <><circle cx={C} cy={C} r={YOU_R} className="sr-you-bg" /><text x={C} y={C + 12} textAnchor="middle" className="sr-you-t">{initials(name || 'You')}</text></>}
    </svg>
  );
}
