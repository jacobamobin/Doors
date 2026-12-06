'use client';
/**
 * The launch sequence: after a pick, a full-screen white view of the run starting, with a minimum duration
 * (LAUNCH_MIN_MS) so it can be read, then the reveal. It is the agent cloud forming (the same cloud as the fleet
 * view), from this session's real data: you in the middle, the run's open slots as a soft halo around you, its
 * lanes clustered by the person or site they are on, pages recalled from memory in their site's cluster in a calm
 * memory colour (never as working), your own four profiles with what the rows say about each, the sites read as
 * tiles with their logos and counts, the people found, and the run's totals.
 *
 * Working bubbles pulse while a call is in flight (the stream's lanes, plus the server's own slots-in-use and
 * calls-in-flight counts) and swell when a finding is saved. The fully lit state holds LAUNCH_LIT_MS before the
 * reveal so it can be read.
 *
 * Ready before the minimum: the build is held (store.holdReady) until the minimum, then revealed.
 * Not ready by LAUNCH_MAX_MS: the sequence hands over to the fleet view, which stays until the build is ready.
 * Reveal: the map is uncovered (its entrance plays) with an orange ripple from you as the doors appear.
 * Esc or Skip jumps to the reveal.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { world } from '@/world/instance';
import { Counter } from './Panels';
import { DoorMark } from './Companion';
import { useLatestSwarm, type SwarmAgent } from './swarm/data';
import { useFleet } from './swarm/Fleet';
import { pageTitle } from './swarm/Stage';
import { paced } from './launchPace';
import { useImg } from './useImg';
import { portraitSrc } from '@/world/atlas';
import { AgentCloud, iconSrc, type CloudNode } from './swarm/Cloud';
import { laneNode, photoIndex, rowNode } from './swarm/cloud-nodes';
import { ownProfiles, PROFILE_WORDS, type Profile } from './profiles';

/** launch sequence minimum duration */
export const LAUNCH_MIN_MS = 6000;
/** the fully lit state is held this long before the reveal */
export const LAUNCH_LIT_MS = 1000;
/** pages and counters stream in until this point (then the fully lit state holds) */
const STREAM_MS = LAUNCH_MIN_MS - LAUNCH_LIT_MS;
/** after this the launch sequence hands over to the fleet view until the build is ready */
export const LAUNCH_MAX_MS = 8000;
/** the slot grid before the run reports its own size (core's run.maxWidth) */
const DEFAULT_SLOTS = 128;
const FADE_MS = 650;
/** page bubbles drawn at most (the site tiles carry the full counts) */
const PAGE_BUBBLES = 48;

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const fmtTokens = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${Math.round(v / 1e3)}k` : v.toLocaleString('en-CA'));
const plural = (v: number, one: string, many = one + 's') => `${v.toLocaleString('en-CA')} ${v === 1 ? one : many}`;

type Stage = 'seq' | 'hold' | 'reveal';

/** set by the sequence each frame: when its fully lit state began */
let litSince: number | null = null;
/** set by the sequence: the run had already ended when the sequence opened (its minimum is then shorter) */
let runOver = false;
const OVER_MIN_MS = 2500;

const cover = (on: boolean) => { try { world()?.setCovered(on); } catch { /* the map may not be up */ } };

export function Launch() {
  const phase = useRooms((s) => s.phase);
  const prev = useRef(phase);
  const [t0, setT0] = useState<number | null>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const [ripple, setRipple] = useState<{ x: number; y: number; key: number } | null>(null);
  // the white sequence itself: on from the pick, fading out when it hands over or reveals
  const [seq, setSeq] = useState<'on' | 'out' | null>(null);
  // Esc or Skip: straight to the reveal, minimum or not
  const skipped = useRef(false);
  const skip = () => { skipped.current = true; useRooms.getState().skip(); };
  const fadeOut = () => { setSeq((v) => (v === 'on' ? 'out' : v)); setTimeout(() => setSeq((v) => (v === 'out' ? null : v)), FADE_MS + 60); };

  // a fresh pick starts it (a reopened session goes straight to the app)
  useEffect(() => {
    const p = prev.current;
    prev.current = phase;
    if (p === 'candidates' && phase === 'building') {
      setT0(performance.now());
      litSince = null;
      runOver = false;
      setStage('seq');
      setSeq('on');
      skipped.current = false;
      useRooms.getState().holdReady(true);
      document.documentElement.classList.add('launching');
      cover(true);
    }
  }, [phase]);

  const reveal = () => {
    setStage('reveal');
    fadeOut();
    useRooms.getState().holdReady(false);
    cover(false);
    if (!reduced()) {
      const g = useRooms.getState().graph;
      let at: { x: number; y: number } | null = null;
      try { at = g ? world()?.screenOf({ kind: 'person', id: g.meId }) ?? null : null; } catch { /* no map */ }
      const x = at && at.x > 0 && at.x < innerWidth ? at.x : (innerWidth + 440) / 2;
      const y = at && at.y > 0 && at.y < innerHeight ? at.y : innerHeight / 2;
      setRipple({ x, y, key: performance.now() });
    }
    setTimeout(() => document.documentElement.classList.remove('launching'), FADE_MS + 250);
    setTimeout(() => { setStage(null); setT0(null); setRipple(null); }, 1800);
  };

  // the clock: minimum, hand-over and reveal
  useEffect(() => {
    if (!stage || stage === 'reveal' || t0 == null) return;
    const id = setInterval(() => {
      const n = performance.now();
      const el = n - t0;
      const s = useRooms.getState();
      const min = runOver ? OVER_MIN_MS : LAUNCH_MIN_MS;
      if (stage === 'seq' && el >= min && s.launchHold) s.holdReady(false);
      // the fully lit state is read for LAUNCH_LIT_MS first (a late burst of pages pushes it back, up to the hand-over)
      const read = litSince != null && n - litSince >= LAUNCH_LIT_MS;
      if (s.phase === 'ready' && (stage === 'hold' || skipped.current || (el >= min && (read || runOver || el >= LAUNCH_MAX_MS)))) { reveal(); return; }
      // on a phone the sequence itself is the compact fleet view: it stays, with its progress line, until ready
      if (stage === 'seq' && el >= LAUNCH_MAX_MS && window.innerWidth > 700) {
        setStage('hold');
        fadeOut();
        document.documentElement.classList.remove('launching');
      }
    }, 200);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, t0]);

  // Esc skips to the reveal
  useEffect(() => {
    if (stage !== 'seq' && stage !== 'hold') return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); skip(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [stage]);

  // leaving the app mid-sequence (a fresh start) clears it
  useEffect(() => {
    if (phase !== 'enter' || !stage) return;
    setStage(null); setT0(null); setSeq(null);
    document.documentElement.classList.remove('launching');
    useRooms.getState().holdReady(false);
  }, [phase, stage]);

  return (
    <>
      {seq && t0 != null && <Sequence t0={t0} out={seq === 'out'} onSkip={skip} />}
      {ripple && <Ripple key={ripple.key} x={ripple.x} y={ripple.y} />}
    </>
  );
}

/** The orange ripple and the door opening at your spot on the map; it follows you while the camera flies home. */
function Ripple({ x, y }: { x: number; y: number }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const end = performance.now() + 1800;
    const follow = () => {
      const g = useRooms.getState().graph;
      let at: { x: number; y: number } | null = null;
      try { at = g ? world()?.screenOf({ kind: 'person', id: g.meId }) ?? null : null; } catch { /* no map */ }
      if (at && el.current && at.x > 0 && at.y > 0 && at.x < innerWidth && at.y < innerHeight) { el.current.style.left = `${at.x}px`; el.current.style.top = `${at.y}px`; }
      if (performance.now() < end) raf = requestAnimationFrame(follow);
    };
    raf = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <div ref={el} className="ln-ripple" style={{ left: x, top: y }} aria-hidden><i /><i /><i /><span className="ln-door"><b /></span></div>;
}


/** the site's own icon, for the well-known sources by their main host */
const ICON_HOST: Record<string, string> = { Devpost: 'devpost.com', GitHub: 'github.com', LinkedIn: 'linkedin.com', Luma: 'lu.ma', Instagram: 'instagram.com', Eventbrite: 'eventbrite.com' };

interface Site { site: string; host: string; pages: number; mem: number; reading: number; titles: string[] }

function Tile({ s, now, i }: { s: Site; now: number; i: number }) {
  const icon = useImg(iconSrc(s.host));
  const title = s.titles.length ? s.titles[Math.floor(now / 2600 + i) % s.titles.length] : null;
  return (
    <div className="lt" style={{ ['--i' as string]: i }}>
      <span className="lt-ic">{icon ? <img src={icon} alt="" /> : <i>{s.site.charAt(0)}</i>}</span>
      <span className="lt-tx">
        <span className="lt-hd"><b>{s.site}</b><span className="lt-n tnum"><Counter value={s.pages} /></span></span>
        <span className="lt-sub">
          {s.reading > 0 ? <em className="lt-reading">reading</em> : s.mem === s.pages ? <em className="sw-mem">memory</em> : s.mem > 0 ? <em className="sw-mem">{s.mem} memory</em> : null}
          {title && <span key={title} className="lt-title">{title}</span>}
        </span>
      </span>
    </div>
  );
}

/** Your own four profiles and what the run's rows say about each (never read unless a row says so). */
export function ProfileRow({ rows, className = '' }: { rows: SwarmAgent[]; className?: string }) {
  const picked = useRooms((s) => s.picked);
  const graph = useRooms((s) => s.graph);
  const me = graph ? graph.people[graph.meId] : null;
  const list = ownProfiles(rows, { Devpost: picked?.devpost ?? me?.devpost, GitHub: picked?.github ?? me?.github, Instagram: me?.instagram });
  return (
    <div className={`ln-prof ${className}`} aria-label="Your profiles">
      {list.map((p) => <ProfileChip key={p.site} p={p} />)}
    </div>
  );
}
function ProfileChip({ p }: { p: Profile }) {
  const icon = useImg(iconSrc(p.host));
  return (
    <span className={`lp lp-${p.state}`} title={p.url ?? undefined}>
      <span className="lp-ic">{icon ? <img src={icon} alt="" /> : <i>{p.site.charAt(0)}</i>}</span>
      <span className="lp-tx"><b>{p.site}</b><span>{PROFILE_WORDS[p.state]}</span></span>
    </span>
  );
}

function FoundFace({ name, url, i }: { name: string; url: string; i: number }) {
  const src = useImg(portraitSrc(url, 128));
  if (!src) return null;
  return <img className="ln-face" src={src} alt="" title={name} style={{ ['--i' as string]: i }} />;
}

function Sequence({ t0, out, onSkip }: { t0: number; out: boolean; onSkip: () => void }) {
  const name = useRooms((s) => s.name);
  const graph = useRooms((s) => s.graph);
  const picked = useRooms((s) => s.picked);
  const swarm = useLatestSwarm();
  const fleet = useFleet(swarm);
  const still = useMemo(reduced, []);
  const [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 150); return () => clearInterval(id); }, []);
  const now = performance.now();
  const el = now - t0;
  const all = useMemo(() => (swarm?.agents ?? []).filter((a) => a.url || a.title), [swarm?.agents]);
  const run = swarm?.run;
  // the run starts at the pick, so the sequence often opens well into it: then everything already in is shown
  // at once (no climb), and a run that has already ended shows its finished totals and hands over sooner
  const joined = useRef<'start' | 'mid' | 'over' | null>(null);
  if (joined.current == null && swarm) {
    const started = run?.startedAt ?? null;
    const pickedAt = useRooms.getState().pickedAt;
    joined.current = run?.active === false && started != null && !run?.planned ? 'over'
      : (started != null && Date.now() - started > 4000) || (pickedAt != null && t0 - pickedAt > 4000) ? 'mid' : 'start';
  }
  const late = joined.current === 'mid' || joined.current === 'over';
  runOver = joined.current === 'over';
  // the session's pages appear one by one across the minimum (recalled ones marked memory)
  const { at, litAt } = paced(t0, all.map((a) => a.id), now, STREAM_MS);
  const shown = still || late ? all : all.filter((a) => (at.get(a.id) ?? Infinity) <= now);
  const lit = still || late || now >= litAt;
  if (lit && litSince == null) litSince = now;
  if (!lit) litSince = null;
  const p = lit ? 1 : Math.min(1, el / STREAM_MS);
  const ease = 1 - Math.pow(1 - p, 2);
  const width = run?.width || fleet?.width || null;
  const t = swarm?.totals;
  const pages = all.filter((a) => a.status === 'done' || a.status === 'cached').length;
  const stored = all.filter((a) => a.status === 'cached').length;
  const recalled = shown.filter((a) => a.status === 'cached').length;
  const projects = t?.projects ?? all.reduce((s, a) => s + (a.found?.projects ?? 0), 0);
  const climb = (v: number | null | undefined) => (v == null ? v : Math.round(v * ease));
  const counts: [string, number | null | undefined][] = [
    ['people', climb(t?.people)], ['events', climb(t?.events)], ['projects', climb(projects)], ['ties', climb(graph ? graph.edges.length : null)], ['pages read', pages],
  ];
  const model = run?.model ?? all.find((a) => a.model)?.model ?? null;
  const where = run?.gpuLabel ?? null;
  const total = Math.max(1, run?.maxWidth ?? fleet?.width ?? DEFAULT_SLOTS);
  const tokens = run?.tokens ?? fleet?.totals.tokens ?? null;
  const first = name.split(/\s+/)[0] || 'you';

  // ── the cloud, from this session's own lanes and rows ──
  const photos = useMemo(() => photoIndex(graph), [graph]);
  const lanes = fleet?.agents ?? [];
  const laneNodes = fleet ? lanes.map((a) => laneNode(a, photos, fleet, now)) : [];
  const laneLive = laneNodes.filter((n) => n.state === 'live' || n.state === 'save').length;
  // the server's own counts of slots in use and model calls in flight: any beyond the lanes the stream has shown
  // are drawn as working agents near you (it does not say what they are on)
  const serverLive = Math.min(total, Math.max(run?.inUse ?? 0, run?.callsInFlight ?? 0));
  const extra = Math.max(0, serverLive - laneLive);
  const live = laneLive + extra;
  // pages as they arrive: recalled ones in their site's cluster as memory, pages read now as done
  const pageNodes = shown.filter((a) => a.status === 'cached' || a.status === 'done' || a.status === 'running' || a.status === 'extracting').slice(-PAGE_BUBBLES).map(rowNode);
  // the rest of the run's slots, open once its width (or the planned size) is known, as a soft halo around you
  const opened = Math.min(total, width ?? run?.maxWidth ?? 0);
  const free = Math.max(0, opened - lanes.length - extra);
  const nodes: CloudNode[] = [
    ...laneNodes,
    ...Array.from({ length: extra }, (_, i) => ({ id: `busy:${i}`, state: 'live' as const, group: '', host: null, photo: null, name: 'An agent', detail: 'model call in flight' })),
    ...pageNodes,
  ];
  // a page read now that brought something flashes its bubble once
  const flashed = useRef(new Map<string, number>());
  for (const n of nodes) {
    if (!n.id.startsWith('row:')) continue;
    const a = shown.find((x) => `row:${x.id}` === n.id);
    if (a && a.status === 'done' && a.found && a.found.people + a.found.events > 0 && !flashed.current.has(n.id)) flashed.current.set(n.id, now);
    const f = flashed.current.get(n.id);
    if (f != null && now - f < 2600) { n.flashAt = f; if (a?.found) n.claim = [a.found.people ? plural(a.found.people, 'person', 'people') : null, a.found.events ? plural(a.found.events, 'event') : null].filter(Boolean).join(', ') + ` on ${a.source}`; }
  }

  // ── sources: one tile per site ──
  const sites = useMemo<Site[]>(() => {
    const by = new Map<string, SwarmAgent[]>();
    for (const a of shown) (by.get(a.source) ?? by.set(a.source, []).get(a.source)!).push(a);
    return [...by].map(([site, as]) => {
      const hosts = new Map<string, number>();
      for (const a of as) if (a.host) hosts.set(a.host, (hosts.get(a.host) ?? 0) + 1);
      const host = ICON_HOST[site] ?? [...hosts].sort((x, y) => y[1] - x[1])[0]?.[0] ?? site.toLowerCase();
      return {
        site, host,
        pages: as.length,
        mem: as.filter((a) => a.status === 'cached').length,
        reading: as.filter((a) => a.status === 'running' || a.status === 'extracting').length,
        titles: as.slice(-6).reverse().map((a) => pageTitle(a)).filter(Boolean),
      };
    }).sort((a, b) => b.pages - a.pages).slice(0, 6);
  }, [shown]);

  // ── people found, as their photos appear in the session's graph ──
  const firstFace = useRef<number | null>(null);
  const withPhotos = graph ? Object.values(graph.people).filter((q) => q.id !== graph.meId && q.photoUrl) : [];
  if (withPhotos.length && firstFace.current == null) firstFace.current = now;
  const faceN = still ? withPhotos.length : firstFace.current == null ? 0 : Math.min(withPhotos.length, 1 + Math.floor((now - firstFace.current) / 220));
  const faces = withPhotos.slice(0, Math.min(14, faceN));
  const you = picked?.photoUrl ?? (graph ? graph.people[graph.meId]?.photoUrl ?? null : null);
  const memN = nodes.filter((n) => n.state === 'mem').length;

  const heading = runOver ? <><span className="tnum">{run?.peak ?? (lanes.length || run?.maxWidth || total)}</span> agents read <span className="tnum">{pages}</span> {pages === 1 ? 'page' : 'pages'}</>
    : live > 0 ? <>Dispatching <span className="tnum">{width != null ? Math.max(width, live) : live}</span> agents</>
    : width != null ? <>Dispatching <span className="tnum">{width}</span> agents</>
    : run?.maxWidth != null ? <>Starting up to <span className="tnum">{run.maxWidth}</span> agents</>
    : stored > 0 ? <>Recalling <span className="tnum">{stored}</span> {stored === 1 ? 'page' : 'pages'} from memory</>
    : 'Starting your agents';

  return (
    <div className={`ln ${out ? 'out' : ''} ${still ? 'still' : ''}`} role="status" aria-label="Your agents are starting">
      <header className="ln-top">
        <div className="ld-brand"><DoorMark size={18} />Doors</div>
        <button type="button" className="ln-skip" onClick={onSkip}>Skip <kbd>Esc</kbd></button>
      </header>
      <div className="ln-body">
        <div className="ln-head">
          <span className="ln-kicker"><span className="sw-pdot live" />{where ? `Live on ${where}` : 'Live'}{fleet?.mock && <span className="flt-mock">mock data</span>}</span>
          <h1>{heading}</h1>
          <p>{runOver ? 'Read' : 'Reading'} the public web for {first}{stored > 0 ? `, with ${plural(stored, 'page')} already in memory` : ''}.</p>
          {el >= LAUNCH_MAX_MS && <p className="ln-hold">Your doors open as soon as the first results are in.</p>}
        </div>
        <ProfileRow rows={swarm?.agents ?? []} />
        <div className="ln-stage">
          <div className="ln-tiles l">{sites.filter((_, i) => i % 2 === 0).map((s) => <Tile key={s.site} s={s} now={now} i={sites.indexOf(s)} />)}</div>
          <div className="ln-core">
            <AgentCloud nodes={nodes} you={you} youName={name} slots={opened} className="ln-cloud" label={`${live} agents working, ${memN} pages recalled from memory`} />
            <div className="ln-legend">
              {live > 0 && <span><i className="k-live" /><b className="tnum">{live}</b> working now</span>}
              {memN > 0 && <span><i className="k-mem" /><b className="tnum">{stored}</b> recalled from memory</span>}
              {free > 0 && <span><i className="k-open" /><b className="tnum">{free}</b> slots ready</span>}
            </div>
            {faces.length > 0 && <div className="ln-faces" aria-label="People found">{faces.map((q, i) => <FoundFace key={q.id} name={q.name} url={q.photoUrl!} i={i} />)}{withPhotos.length > faces.length && <span className="tnum">+{withPhotos.length - faces.length}</span>}</div>}
          </div>
          <div className="ln-tiles r">{sites.filter((_, i) => i % 2 === 1).map((s) => <Tile key={s.site} s={s} now={now} i={sites.indexOf(s)} />)}</div>
        </div>
        <div className="ln-counts">
          {counts.filter(([, v]) => v != null).map(([k, v]) => (
            <div key={k}><b className="tnum"><Counter value={v as number} /></b><span>{k}</span>{k === 'pages read' && stored > 0 && <small className="ln-rec"><em className="sw-mem">memory</em> <span className="tnum">{stored}</span> recalled</small>}</div>
          ))}
        </div>
        <footer className="ln-where">
          <div className="ln-run">
            {where && <span>Running on <b>{where}</b></span>}
            {model && <span>Model <b>{model}</b></span>}
            {live > 0 && <span><b className="tnum">{live}</b> of <b className="tnum">{Math.max(width ?? total, live)}</b> slots in use</span>}
            {tokens != null && tokens > 0 && <span><b className="tnum">{fmtTokens(tokens)}</b> tokens this run</span>}
          </div>
          <p>Pages are read and enriched by an open model on Canadian GPUs.</p>
        </footer>
      </div>
    </div>
  );
}
