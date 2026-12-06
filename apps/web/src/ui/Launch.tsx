'use client';
/**
 * The launch sequence: after a pick, a full-screen white view of the run starting, with a minimum duration
 * (LAUNCH_MIN_MS) so it can be read, then the reveal. Everything on it is this session's real data: the run's
 * own width, its GPU banks, the pages its agents read grouped by site (pages already in memory are marked
 * Recalled, with no durations), and its totals. Pages already in memory appear with the swarm reveal animation.
 *
 * Everything streams across the minimum: the session's pages (stored ones marked memory) appear one by one, the
 * counters climb to the real totals, and the slot grid is drawn from the first frame (idle until the run reports
 * its width and slots in use). The fully lit state holds LAUNCH_LIT_MS before the reveal so it can be read.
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
import type { Fleet, FleetState } from './swarm/fleet-data';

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

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const secs = (ms: number) => `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
const fmtTokens = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${Math.round(v / 1e3)}k` : v.toLocaleString('en-CA'));
const plural = (v: number, one: string, many = one + 's') => `${v.toLocaleString('en-CA')} ${v === 1 ? one : many}`;

type Stage = 'seq' | 'hold' | 'reveal';

/**
 * When each page appears: pages seen together are spread evenly up to the end of the stream (or, for a burst that
 * arrives late, over the next 1.2 s), after the ones already scheduled. litAt is when the last one is in.
 */
const pacing = { t0: 0, at: new Map<string, number>(), last: 0 };
function paced(t0: number, ids: string[], now: number): { at: Map<string, number>; litAt: number } {
  if (pacing.t0 !== t0) { pacing.t0 = t0; pacing.at = new Map(); pacing.last = t0 + 250; }
  const fresh = ids.filter((id) => !pacing.at.has(id));
  if (fresh.length) {
    const from = Math.max(now, pacing.last);
    const end = Math.max(t0 + STREAM_MS, from + 1200);
    const gap = (end - from) / fresh.length;
    fresh.forEach((id, i) => pacing.at.set(id, from + (i + 1) * gap));
    pacing.last = end;
  }
  return { at: pacing.at, litAt: Math.max(t0 + STREAM_MS, pacing.last) };
}
/** set by the sequence each frame: when its fully lit state began */
let litSince: number | null = null;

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
      if (stage === 'seq' && el >= LAUNCH_MIN_MS && s.launchHold) s.holdReady(false);
      // the fully lit state is read for LAUNCH_LIT_MS first (a late burst of pages pushes it back, up to the hand-over)
      const read = litSince != null && n - litSince >= LAUNCH_LIT_MS;
      if (s.phase === 'ready' && (stage === 'hold' || skipped.current || (el >= LAUNCH_MIN_MS && (read || el >= LAUNCH_MAX_MS)))) { reveal(); return; }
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

const LIVE: FleetState[] = ['search', 'fetch', 'read', 'save', 'verify', 'think', 'other'];

/**
 * The run's slots: every slot it may grow to, in halves by slot range (the endpoint does not say which GPU served
 * a call), lit as each lane starts work.
 */
function Banks({ fleet, total, width, inUse, boot }: { fleet: Fleet | null; total: number; width: number | null; inUse: number | null; boot: boolean }) {
  const lanes = fleet?.agents ?? [];
  const bySlot = new Map(lanes.map((a) => [a.slot, a]));
  const base = lanes.length && !lanes.some((a) => a.slot === 0) ? 1 : 0;
  const per = fleet?.perGpu || 64;
  // without per-lane events, the run's own count of slots in use lights that many (which slot is not reported)
  const countOnly = !lanes.length && inUse != null;
  // slots inside the run's width are lit (open) as soon as the width is known, before any is in use
  const open = (g: number) => (width == null ? 0 : Math.max(0, Math.min(per, width - g * per)));
  const halves = Array.from({ length: Math.max(1, Math.ceil(total / per)) }, (_, g) => g);
  return (
    <div className={`ln-banks ${boot ? 'boot' : ''}`}>
      {halves.map((g) => {
        const slots = Array.from({ length: Math.min(per, total - g * per) }, (_, i) => base + g * per + i);
        const busy = countOnly ? Math.max(0, Math.min(slots.length, (inUse ?? 0) - g * per)) : slots.filter((s) => { const a = bySlot.get(s); return !!a && LIVE.includes(a.state); }).length;
        return (
          <div key={g} className="ln-bank">
            <div className="ln-bank-hd"><b>Slots {slots[0]}–{slots[slots.length - 1]}</b><span className="tnum">{busy} working{width != null && busy === 0 && open(g) > 0 ? ` · ${open(g)} ready` : ''}</span></div>
            <div className="ln-bar" aria-hidden><i style={{ width: `${(100 * busy) / Math.max(1, slots.length)}%` }} /></div>
            <ol className="ln-cells">
              {slots.map((s, i) => {
                const a = bySlot.get(s);
                const n = s - base;
                const st = countOnly ? (n < (inUse ?? 0) ? 'live' : width != null && n < width ? 'open' : 'idle')
                  : !a ? (width != null && n < width ? 'open' : 'idle') : LIVE.includes(a.state) ? 'live' : a.state === 'recalled' ? 'recalled' : a.state === 'failed' ? 'failed' : a.state === 'done' ? 'done' : 'idle';
                return <li key={s} className={`c-${st}`} style={{ ['--i' as string]: i }} />;
              })}
            </ol>
          </div>
        );
      })}
    </div>
  );
}

/** Pages read, grouped by site, newest first; recalled pages carry the memory mark and no duration. */
function Sites({ agents }: { agents: SwarmAgent[] }) {
  const groups = useMemo(() => {
    const by = new Map<string, SwarmAgent[]>();
    for (const a of agents) if (a.url || a.title) (by.get(a.source) ?? by.set(a.source, []).get(a.source)!).push(a);
    return [...by].map(([site, as]) => ({ site, host: as.find((a) => a.host)?.host ?? site.toLowerCase(), agents: as })).sort((a, b) => b.agents.length - a.agents.length).slice(0, 6);
  }, [agents]);
  if (!groups.length) return <div className="ln-sites empty"><span className="ln-wait">Waiting for the first pages…</span></div>;
  return (
    <div className="ln-sites">
      {groups.map((g) => (
        <section key={g.site} className="ln-site">
          <header><i>{g.site.charAt(0).toUpperCase()}</i><b>{g.host}</b><span className="tnum">{plural(g.agents.length, 'page')}</span></header>
          <ul>
            {g.agents.slice(-3).reverse().map((a) => (
              <li key={a.id} className={`s-${a.status}`}>
                <span className="ln-dot" />
                <span className="ln-title">{pageTitle(a)}</span>
                <span className="ln-meta tnum">
                  {a.status === 'cached' ? <em className="sw-mem">memory</em> : a.status === 'running' || a.status === 'extracting' || a.status === 'queued' ? 'reading' : a.status === 'failed' ? 'could not read' : a.ms != null ? secs(a.ms) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Sequence({ t0, out, onSkip }: { t0: number; out: boolean; onSkip: () => void }) {
  const name = useRooms((s) => s.name);
  const graph = useRooms((s) => s.graph);
  const swarm = useLatestSwarm();
  const fleet = useFleet(swarm);
  const still = useMemo(reduced, []);
  const [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 150); return () => clearInterval(id); }, []);
  const now = performance.now();
  const el = now - t0;
  const all = useMemo(() => (swarm?.agents ?? []).filter((a) => a.url || a.title), [swarm?.agents]);
  // the session's pages stream in across the minimum (the swarm reveal animation), stored ones marked memory
  const { at, litAt } = paced(t0, all.map((a) => a.id), now);
  const shown = still ? all : all.filter((a) => (at.get(a.id) ?? Infinity) <= now);
  const lit = still || now >= litAt;
  if (lit && litSince == null) litSince = now;
  if (!lit) litSince = null;
  // counters climb through the stream to the real totals (eased), and track them once lit
  const p = lit ? 1 : Math.min(1, el / STREAM_MS);
  const ease = 1 - Math.pow(1 - p, 2);
  const run = swarm?.run;
  const width = run?.width ?? fleet?.width ?? null;
  const t = swarm?.totals;
  // pages read count every real page the moment it arrives (the list below still streams them in);
  // recalled ones are counted and marked as recalled
  const pages = all.filter((a) => a.status === 'done' || a.status === 'cached').length;
  const stored = all.filter((a) => a.status === 'cached').length;
  const recalled = shown.filter((a) => a.status === 'cached').length;
  const projects = t?.projects ?? all.reduce((s, a) => s + (a.found?.projects ?? 0), 0);
  const climb = (v: number | null | undefined) => (v == null ? v : Math.round(v * ease));
  const cells: [string, number | null | undefined][] = [
    ['people', climb(t?.people)], ['events', climb(t?.events)], ['projects', climb(projects)], ['ties', climb(graph ? graph.edges.length : null)], ['pages read', pages],
  ];
  const model = run?.model ?? all.find((a) => a.model)?.model ?? null;
  const where = run?.gpuLabel ?? null;
  const total = run?.maxWidth ?? fleet?.width ?? DEFAULT_SLOTS;
  const inUse = run?.inUse ?? (fleet?.agents.length ? fleet.totals.active : null);
  const tokens = swarm?.run?.tokens ?? fleet?.totals.tokens ?? null;
  const first = name.split(/\s+/)[0] || 'you';
  return (
    <div className={`ln ${out ? 'out' : ''} ${still ? 'still' : ''}`} role="status" aria-label="Your agents are starting">
      <header className="ln-top">
        <div className="ld-brand"><DoorMark size={18} />Doors</div>
        <button type="button" className="ln-skip" onClick={onSkip}>Skip <kbd>Esc</kbd></button>
      </header>
      <div className="ln-body">
        <div className="ln-head">
          <span className="ln-kicker"><span className="sw-pdot live" />{where ? `Live on ${where}` : 'Live'}{fleet?.mock && <span className="flt-mock">mock data</span>}</span>
          <h1>{width != null ? <>Dispatching <span className="tnum">{width}</span> agents</>
            : !run && el >= 4000 && stored > 0 ? <>Recalling <span className="tnum">{stored}</span> {stored === 1 ? 'page' : 'pages'} from memory</>
            : 'Dispatching agents'}</h1>
          <p>Reading the public web for {first}{recalled > 0 ? `, with ${plural(recalled, 'page')} already in memory` : ''}.</p>
          {el >= LAUNCH_MAX_MS && <p className="ln-hold">Your doors open as soon as the first results are in.</p>}
        </div>
        <Banks fleet={fleet} total={total} width={width} inUse={inUse} boot={el < 2400 && !still} />
        <div className="ln-counts">
          {cells.filter(([, v]) => v != null).map(([k, v]) => (
            <div key={k}><b className="tnum"><Counter value={v as number} /></b><span>{k}</span>{k === 'pages read' && stored > 0 && <small className="ln-rec"><em className="sw-mem">memory</em> <span className="tnum">{stored}</span> recalled</small>}</div>
          ))}
        </div>
        <Sites agents={shown} />
        {(
          <footer className="ln-where">
            <div className="ln-run">
              {where && <span>Running on <b>{where}</b></span>}
              {model && <span>Model <b>{model}</b></span>}
              {inUse != null && width != null && <span><b className="tnum">{inUse}</b> of <b className="tnum">{width}</b> slots in use</span>}
              {tokens != null && tokens > 0 && <span><b className="tnum">{fmtTokens(tokens)}</b> tokens this run</span>}
            </div>
            <p>Pages are read and enriched by an open model on Canadian GPUs.</p>
          </footer>
        )}
      </div>
    </div>
  );
}
