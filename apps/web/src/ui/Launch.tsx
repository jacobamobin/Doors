'use client';
/**
 * The launch sequence: after a pick, a full-screen white view of the run starting, with a minimum duration
 * (LAUNCH_MIN_MS) so it can be read and talked over, in four phases with a caption each (PHASES: agents
 * dispatching around your photo, your profiles resolving one by one, site tiles and page counts climbing, people
 * found), then a hold on the ring-style sources view (SOURCES_HOLD_MS, "Open my map" ends it early), then the
 * reveal. It is the agent cloud forming (the same cloud as the fleet
 * view), from this session's real data: you in the middle, the run's open slots as a soft halo around you, its
 * lanes clustered by the person or site they are on, pages recalled from memory in their site's cluster in a calm
 * memory colour (never as working), your own four profiles with what the rows say about each, the sites read as
 * tiles with their logos and counts, the people found, and the run's totals.
 *
 * Working bubbles pulse while a call is in flight (the stream's lanes, plus the server's own slots-in-use and
 * calls-in-flight counts) and swell when a finding is saved. The fully lit state holds LAUNCH_LIT_MS before the
 * reveal so it can be read.
 *
 * Ready early: the build is held (store.holdReady) through the sequence and the sources hold, then revealed.
 * Not ready by then: the sources view stays until the build is ready. On a phone there is no sources hold: the
 * sequence itself stays until ready.
 * Your photo is carried across each step (the cloud's centre to the sources view's centre to your spot on the map).
 * Reveal: the map is uncovered (its entrance plays) with an orange ripple from you as the doors appear.
 * Esc or Skip jumps to the reveal at every step.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { presenterKey, setHeld, shiftClock, toggleHeld, usePresenter, vnow } from '@/state/presenter';
import { PresenterHint } from './PresenterHint';
import { world } from '@/world/instance';
import { Counter } from './Panels';
import { DoorMark } from './Companion';
import { siteLabel, useLatestSwarm, type SwarmAgent, type SwarmProfile } from './swarm/data';
import { fmtRate, useFleet } from './swarm/Fleet';
import { pageTitle } from './swarm/Stage';
import { SourceRings } from './swarm/SourceRings';
import { useLaunches } from './swarm/Swarm';
import { paced } from './launchPace';
import { useImg } from './useImg';
import { portraitSrc } from '@/world/atlas';
import { AgentCloud, iconSrc, type CloudNode } from './swarm/Cloud';
import { laneNode, photoIndex, rowNode } from './swarm/cloud-nodes';
import { ownProfiles, profilesFromServer, PROFILE_WORDS, type Profile } from './profiles';

/** launch sequence minimum duration */
export const LAUNCH_MIN_MS = 12_000;
/** when each phase starts (ms into the sequence): agents dispatching, your profiles, sites and pages, people found */
export const PHASES = [0, 2500, 5500, 8500] as const;
/** your profiles resolve one by one, this far apart */
const PROFILE_STEP_MS = 300;
/** the fully lit state is held this long before the sources view */
export const LAUNCH_LIT_MS = 1500;
/** pages and counters stream in from the third phase until this point (then the fully lit state holds) */
const STREAM_FROM = PHASES[2];
/** every phase ends on a still frame this long before the next one starts (presenter pacing) */
export const PHASE_STILL_MS = 1500;
const STREAM_MS = PHASES[3] - PHASE_STILL_MS;
/** the sequence moves on to the sources view by this point at the latest, even if a late burst is still landing */
export const LAUNCH_MAX_MS = 14_000;
/** the hold on the ring-style sources view before the map ("Open my map" ends it early) */
export const SOURCES_HOLD_MS = 6000;
/** the slot grid before the run reports its own size (core's run.maxWidth) */
const DEFAULT_SLOTS = 128;
const FADE_MS = 650;
/** page bubbles drawn at most (the site tiles carry the full counts) */
const PAGE_BUBBLES = 48;

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const fmtTokens = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${Math.round(v / 1e3)}k` : v.toLocaleString('en-CA'));
const plural = (v: number, one: string, many = one + 's') => `${v.toLocaleString('en-CA')} ${v === 1 ? one : many}`;

type Stage = 'seq' | 'beat' | 'reveal';

/** set by the sequence each frame: when its fully lit state began */
let litSince: number | null = null;
/** set by the sequence: the run had already ended when the sequence opened (its heading then gives the totals) */
let runOver = false;
const phone = () => typeof window !== 'undefined' && window.innerWidth <= 700;

/**
 * The centre photo hands over: a copy of your photo flies from where it is now (the launch cloud's centre, or
 * the sources view's) to where it lives next (the sources view's centre, or your spot on the map), so it never
 * jumps while one screen fades into the next.
 */
const centreOf = (sel: string): { x: number; y: number; r: number } | null => {
  const b = document.querySelector(sel)?.getBoundingClientRect();
  if (!b || !b.width) return null;
  if (sel.includes('ln-cloud')) return { x: b.left + b.width / 2, y: b.top + b.height / 2, r: Math.max(22, Math.min(48, Math.min(b.width, b.height) * 0.085)) };
  // the sources view: an 800-unit square drawn to fit, your photo at its centre (radius 58)
  return { x: b.left + b.width / 2, y: b.top + b.height / 2, r: (58 * Math.min(b.width, b.height)) / 800 };
};
const flyPhoto = (from: string, to: string | 'map') => {
  if (reduced()) return;
  const a = centreOf(from);
  if (!a) return;
  const s = useRooms.getState();
  const g = s.graph;
  const url = portraitSrc(s.picked?.photoUrl ?? (g ? g.people[g.meId]?.photoUrl : null) ?? null, 192);
  if (!url) return;
  let b: { x: number; y: number; r: number } | null = null;
  if (to !== 'map') b = centreOf(to);
  else {
    let at: { x: number; y: number } | null = null;
    try { at = g ? world()?.screenOf({ kind: 'person', id: g.meId }) ?? null : null; } catch { /* no map */ }
    // the camera may still be flying home: the same fallback spot as the ripple's
    b = at && at.x > 0 && at.y > 0 && at.x < innerWidth && at.y < innerHeight ? { x: at.x, y: at.y, r: 16 } : { x: (innerWidth + 440) / 2, y: innerHeight / 2, r: 16 };
  }
  if (!b) return;
  const el = document.createElement('div');
  el.className = 'ln-fly';
  el.setAttribute('aria-hidden', 'true');
  el.style.backgroundImage = `url("${url}")`;
  el.style.width = el.style.height = `${a.r * 2}px`;
  document.body.appendChild(el);
  const at = (p: { x: number; y: number; r: number }) => `translate(${p.x - a.r}px, ${p.y - a.r}px) scale(${p.r / a.r})`;
  const anim = el.animate(
    [{ transform: at(a), opacity: 1 }, { transform: at(b), opacity: 1, offset: 0.8 }, { transform: at(b), opacity: 0 }],
    { duration: 1000, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
  );
  anim.onfinish = () => el.remove();
  setTimeout(() => el.remove(), 1600);
};

const cover = (on: boolean) => { try { world()?.setCovered(on); } catch { /* the map may not be up */ } };

export function Launch() {
  const phase = useRooms((s) => s.phase);
  const prev = useRef(phase);
  const [t0, setT0] = useState<number | null>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  // the sources view's hold: on from the end of the sequence, fading out at the reveal
  const [beat, setBeat] = useState<{ t0: number; out: boolean } | null>(null);
  const [ripple, setRipple] = useState<{ x: number; y: number; key: number } | null>(null);
  // the white sequence itself: on from the pick, fading out when it hands over or reveals
  const [seq, setSeq] = useState<'on' | 'out' | null>(null);
  // Esc or Skip: straight to the reveal, minimum or not
  const skipped = useRef(false);
  const skip = () => { skipped.current = true; useRooms.getState().skip(); };
  const fadeOut = () => { setSeq((v) => (v === 'on' ? 'out' : v)); setTimeout(() => setSeq((v) => (v === 'out' ? null : v)), FADE_MS + 60); };
  const fadeBeat = () => { setBeat((b) => (b && !b.out ? { ...b, out: true } : b)); setTimeout(() => setBeat((b) => (b?.out ? null : b)), FADE_MS + 60); };
  // "Open my map": ends the hold at once (and, if the build is not ready yet, opens what is there)
  const openMap = () => { skipped.current = true; useRooms.getState().holdReady(false); if (useRooms.getState().phase === 'building') useRooms.getState().skip(); };

  // a fresh pick starts it (a reopened session goes straight to the app)
  useEffect(() => {
    const p = prev.current;
    prev.current = phase;
    if (p === 'candidates' && phase === 'building') {
      setHeld(false);
      setT0(vnow());
      litSince = null;
      runOver = false;
      setStage('seq');
      setSeq('on');
      setBeat(null);
      skipped.current = false;
      useRooms.getState().holdReady(true);
      document.documentElement.classList.add('launching');
      cover(true);
    }
  }, [phase]);

  const reveal = () => {
    flyPhoto(document.querySelector('.lnb svg.sr') ? '.lnb svg.sr' : '.ln-cloud', 'map');
    setStage('reveal');
    fadeOut();
    fadeBeat();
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

  // the clock: minimum, the sources hold and the reveal
  useEffect(() => {
    if (!stage || stage === 'reveal' || t0 == null) return;
    const id = setInterval(() => {
      if (usePresenter.getState().held) return;
      const n = vnow();
      const el = n - t0;
      const s = useRooms.getState();
      if (s.phase === 'ready' && skipped.current) { reveal(); return; }
      // the fully lit state is read for LAUNCH_LIT_MS first (a late burst of pages pushes it back, up to LAUNCH_MAX_MS)
      const read = litSince != null && n - litSince >= LAUNCH_LIT_MS;
      const seqDone = el >= LAUNCH_MIN_MS && (read || el >= LAUNCH_MAX_MS);
      if (stage === 'seq' && seqDone) {
        // on a phone the sequence itself is the compact view: it stays, with its progress line, until ready
        if (phone()) { if (s.launchHold) s.holdReady(false); if (s.phase === 'ready') reveal(); return; }
        setStage('beat');
        setBeat({ t0: n, out: false });
        // once the sources view is drawn, your photo flies from the cloud's centre to its centre
        requestAnimationFrame(() => requestAnimationFrame(() => flyPhoto('.ln-cloud', '.lnb svg.sr')));
        setTimeout(fadeOut, 120);
        return;
      }
      if (stage === 'beat' && beat && n - beat.t0 >= SOURCES_HOLD_MS) {
        if (s.launchHold) s.holdReady(false);
        if (s.phase === 'ready') reveal();
      }
    }, 200);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, t0, beat?.t0]);

  // Esc skips to the reveal; presenter controls: Space holds and continues, → steps to the next phase, ← replays
  // this one (or the one before, right at its start)
  useEffect(() => {
    if (stage !== 'seq' && stage !== 'beat') return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setHeld(false); skip(); return; }
      if (!presenterKey(e) || t0 == null) return;
      e.preventDefault();
      if (e.key === ' ') { toggleHeld(); return; }
      const n = vnow();
      if (stage === 'seq') {
        const el = n - t0;
        const i = PHASES.filter((p) => el >= p).length - 1;
        if (e.key === 'ArrowRight') shiftClock((i + 1 < PHASES.length ? PHASES[i + 1] : LAUNCH_MAX_MS) - el);
        else shiftClock((el - PHASES[i] < 700 && i > 0 ? PHASES[i - 1] : PHASES[i]) - el);
      } else if (beat) {
        if (e.key === 'ArrowRight') { setHeld(false); openMap(); }
        else shiftClock(beat.t0 - n);
      }
    };
    // capture, so the map under the cover never turns on ← / → (its own handler skips a handled key)
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, t0, beat?.t0]);
  // the hold never outlives the launch
  useEffect(() => { if (!stage || stage === 'reveal') setHeld(false); }, [stage]);

  // leaving the app mid-sequence (a fresh start) clears it
  useEffect(() => {
    if ((phase !== 'enter' && phase !== 'candidates') || !stage) return;
    setStage(null); setT0(null); setSeq(null); setBeat(null);
    document.documentElement.classList.remove('launching');
    useRooms.getState().holdReady(false);
  }, [phase, stage]);

  return (
    <>
      {seq && t0 != null && <Sequence t0={t0} out={seq === 'out'} onSkip={skip} />}
      {beat && <SourcesBeat t0={beat.t0} out={beat.out} onOpen={openMap} onSkip={skip} />}
      {ripple && <Ripple key={ripple.key} x={ripple.x} y={ripple.y} />}
      {(stage === 'seq' || stage === 'beat') && <PresenterHint />}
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
const ICON_HOST: Record<string, string> = { Devpost: 'devpost.com', GitHub: 'github.com', LinkedIn: 'linkedin.com', Luma: 'lu.ma', Instagram: 'instagram.com', Eventbrite: 'eventbrite.com', TikTok: 'tiktok.com', X: 'x.com', YouTube: 'youtube.com' };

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
export function ProfileRow({ rows, profiles, shown = Infinity, className = '' }: { rows: SwarmAgent[]; profiles?: SwarmProfileList; shown?: number; className?: string }) {
  const picked = useRooms((s) => s.picked);
  const graph = useRooms((s) => s.graph);
  const me = graph ? graph.people[graph.meId] : null;
  // core's own statuses are the source of truth once /swarm sends them; else what the rows say
  const list = profiles?.length ? profilesFromServer(profiles) : ownProfiles(rows, { Devpost: picked?.devpost ?? me?.devpost, GitHub: picked?.github ?? me?.github, Instagram: me?.instagram });
  return (
    <div className={`ln-prof ${className}`} aria-label="Your profiles">
      {list.map((p, i) => <ProfileChip key={p.site} p={p} wait={i >= shown} />)}
    </div>
  );
}
type SwarmProfileList = SwarmProfile[] | null;
/** wait: not reached yet in the sequence's profile phase (shown without a status, never a guessed one) */
function ProfileChip({ p, wait }: { p: Profile; wait: boolean }) {
  const icon = useImg(iconSrc(p.host));
  return (
    <span className={`lp ${wait ? 'lp-wait' : `lp-${p.state}`}`} title={p.url ?? undefined}>
      <span className="lp-ic">{icon ? <img src={icon} alt="" /> : <i>{p.site.charAt(0)}</i>}</span>
      <span className="lp-tx"><b>{p.site}</b><span>{wait ? '\u00a0' : PROFILE_WORDS[p.state]}</span></span>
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
  const now = vnow();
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
  runOver = joined.current === 'over';
  // the phases: agents dispatching, your profiles one by one, sites and pages, people found. Whatever is already
  // in (a run joined mid-way) is paced through the same phases, so each step can be talked over.
  const phase = still ? 3 : PHASES.filter((p) => el >= p).length - 1;
  const profilesShown = still ? Infinity : el < PHASES[1] ? 0 : 1 + Math.floor((el - PHASES[1]) / PROFILE_STEP_MS);
  // the session's pages appear one by one from the third phase (recalled ones marked memory)
  const { at, litAt } = paced(t0 + STREAM_FROM, all.map((a) => a.id), now, STREAM_MS - STREAM_FROM);
  const shown = still ? all : all.filter((a) => (at.get(a.id) ?? Infinity) <= now);
  const lit = still || now >= litAt;
  if (lit && litSince == null) litSince = now;
  if (!lit) litSince = null;
  const p = lit ? 1 : Math.max(0, Math.min(1, (el - STREAM_FROM) / (STREAM_MS - STREAM_FROM)));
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
    for (const a of shown) { const k = siteLabel(a); (by.get(k) ?? by.set(k, []).get(k)!).push(a); }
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
  if (firstFace.current != null && now < firstFace.current) firstFace.current = null; // ← replayed this phase
  if (withPhotos.length && firstFace.current == null && (still || el >= PHASES[3])) firstFace.current = now;
  const faceN = still ? withPhotos.length : firstFace.current == null ? 0 : Math.min(withPhotos.length, 1 + Math.floor((now - firstFace.current) / 220));
  const faces = withPhotos.slice(0, Math.min(14, faceN));
  const you = picked?.photoUrl ?? (graph ? graph.people[graph.meId]?.photoUrl ?? null : null);
  const memN = nodes.filter((n) => n.state === 'mem').length;

  // one number for the agents dispatched, in the heading and the first caption alike
  const agentsN = live > 0 ? (width != null ? Math.max(width, live) : live) : width;
  const heading = runOver ? <><span className="tnum">{run?.peak ?? (lanes.length || run?.maxWidth || total)}</span> agents read <span className="tnum">{pages}</span> {pages === 1 ? 'page' : 'pages'}</>
    : live > 0 ? <>Dispatching <span className="tnum">{agentsN}</span> agents</>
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
          {run?.modelCalls != null && (
            <div className="ln-calls" aria-label={`${run.modelCalls} model calls this run${run.inUse != null && run.maxWidth != null ? `, ${run.inUse} of ${run.maxWidth} GPU slots in use` : ''}`}>
              <b className="tnum"><Counter value={run.modelCalls} /></b><span>calls</span>
              {run.inUse != null && run.maxWidth != null && <><span className="ln-sep" aria-hidden>·</span><b className="tnum"><Counter value={run.inUse} /></b><span>of {run.maxWidth} GPU slots</span></>}
              {!!run.callsPerSecond && <small className="tnum">{fmtRate(run.callsPerSecond)} per second</small>}
            </div>
          )}
          <p>{runOver ? 'Read' : 'Reading'} the public web for {first}{stored > 0 ? `, with ${plural(stored, 'page')} already in memory` : ''}.</p>
          <ol className="ln-steps" aria-label="Steps">
            {[agentsN != null ? `Dispatching ${agentsN} agents` : 'Dispatching agents', 'Reading your profiles', 'Following who you built with', 'Checking every quote'].map((c, i) => (
              <li key={i} className={i === phase ? 'on' : i < phase ? 'done' : ''} aria-current={i === phase ? 'step' : undefined}><i />{c}</li>
            ))}
          </ol>
          {el >= LAUNCH_MAX_MS && <p className="ln-hold">Your doors open as soon as the first results are in.</p>}
        </div>
        <ProfileRow rows={swarm?.agents ?? []} profiles={swarm?.profiles} shown={profilesShown} />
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
            {run?.width != null && run?.maxWidth != null && run.width > 0 && <span><b className="tnum">{run.width}</b> agents on <b className="tnum">{run.maxWidth}</b> slots</span>}
            {tokens != null && tokens > 0 && <span><b className="tnum">{fmtTokens(tokens)}</b> tokens this run</span>}
          </div>
          <p>Pages are read and enriched by an open model on Canadian GPUs.</p>
        </footer>
      </div>
    </div>
  );
}

/**
 * The sources view as its own beat between the sequence and the map: your photo stays centred while the rings
 * fill with what was read, for SOURCES_HOLD_MS; "Open my map" ends it early.
 */
function SourcesBeat({ t0, out, onOpen, onSkip }: { t0: number; out: boolean; onOpen: () => void; onSkip: () => void }) {
  const swarm = useLatestSwarm();
  const agents = useMemo(() => swarm?.agents ?? [], [swarm?.agents]);
  const tracks = useLaunches(agents, true);
  const still = useMemo(reduced, []);
  const [now, setNow] = useState(() => vnow());
  useEffect(() => { const id = setInterval(() => setNow(vnow()), 160); return () => clearInterval(id); }, []);
  const ready = useRooms((s) => s.phase === 'ready');
  const pages = agents.filter((a) => (a.url || a.title) && (a.status === 'done' || a.status === 'cached'));
  const sites = new Set(pages.map(siteLabel)).size;
  const p = Math.min(1, (now - t0) / SOURCES_HOLD_MS);
  return (
    <div className={`ln lnb ${out ? 'out' : ''} ${still ? 'still' : ''}`} role="status" aria-label="What your agents read">
      <header className="ln-top">
        <div className="ld-brand"><DoorMark size={18} />Doors</div>
        <button type="button" className="ln-skip" onClick={onSkip}>Skip <kbd>Esc</kbd></button>
      </header>
      <div className="lnb-body">
        <div className="ln-head">
          <h1>What your agents read</h1>
          <p><span className="tnum">{pages.length.toLocaleString('en-CA')}</span> {pages.length === 1 ? 'page' : 'pages'} from <span className="tnum">{sites}</span> {sites === 1 ? 'site' : 'sites'}, each fact kept with the page it came from.</p>
        </div>
        <div className="lnb-rings"><SourceRings agents={agents} tracks={tracks} now={still ? Infinity : now} profiles={swarm?.profiles} /></div>
        <div className="lnb-go">
          <button type="button" className="lnb-open" onClick={onOpen}>Open my map<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d="M3 7h8m-3-3 3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
          {p < 1 ? <span className="lnb-bar" aria-hidden><i style={{ transform: `scaleX(${p})` }} /></span>
            : !ready && <span className="lnb-wait">Your doors open as soon as the first results are in.</span>}
        </div>
      </div>
    </div>
  );
}
