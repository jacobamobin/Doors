'use client';
/**
 * The launch sequence: after a pick, a full-screen white view of the run starting, with a minimum duration
 * (LAUNCH_MIN_MS) so it can be read, then the reveal. Everything on it is this session's real data: the run's
 * own width, its GPU banks, the pages its agents read grouped by site (pages already in memory are marked
 * Recalled, with no durations), and its totals. Pages already in memory appear with the swarm reveal animation.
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
import { useLaunches } from './swarm/Swarm';
import { pageTitle } from './swarm/Stage';
import type { Fleet, FleetState } from './swarm/fleet-data';

/** launch sequence minimum duration */
export const LAUNCH_MIN_MS = 5000;
/** after this the launch sequence hands over to the fleet view until the build is ready */
export const LAUNCH_MAX_MS = 7000;
const FADE_MS = 650;

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const secs = (ms: number) => `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
const fmtTokens = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${Math.round(v / 1e3)}k` : v.toLocaleString('en-CA'));
const plural = (v: number, one: string, many = one + 's') => `${v.toLocaleString('en-CA')} ${v === 1 ? one : many}`;

type Stage = 'seq' | 'hold' | 'reveal';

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
      if (s.phase === 'ready' && (stage === 'hold' || el >= LAUNCH_MIN_MS || skipped.current)) { reveal(); return; }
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
function Banks({ fleet, total, boot }: { fleet: Fleet; total: number; boot: boolean }) {
  const bySlot = new Map(fleet.agents.map((a) => [a.slot, a]));
  const base = fleet.agents.some((a) => a.slot === 0) ? 0 : 1;
  const per = fleet.perGpu || 64;
  const halves = Array.from({ length: Math.max(1, Math.ceil(total / per)) }, (_, g) => g);
  return (
    <div className={`ln-banks ${boot ? 'boot' : ''}`}>
      {halves.map((g) => {
        const slots = Array.from({ length: Math.min(per, total - g * per) }, (_, i) => base + g * per + i);
        const busy = slots.filter((s) => { const a = bySlot.get(s); return !!a && LIVE.includes(a.state); }).length;
        return (
          <div key={g} className="ln-bank">
            <div className="ln-bank-hd"><b>Slots {slots[0]}–{slots[slots.length - 1]}</b><span className="tnum">{busy} working</span></div>
            <div className="ln-bar" aria-hidden><i style={{ width: `${(100 * busy) / Math.max(1, slots.length)}%` }} /></div>
            <ol className="ln-cells">
              {slots.map((s, i) => {
                const a = bySlot.get(s);
                const st = !a ? 'idle' : LIVE.includes(a.state) ? 'live' : a.state === 'recalled' ? 'recalled' : a.state === 'failed' ? 'failed' : a.state === 'done' ? 'done' : 'idle';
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
  const el = performance.now() - t0;
  const all = swarm?.agents ?? [];
  // pages already in memory arrive with the swarm reveal animation; live reads as they happen
  const tracks = useLaunches(all);
  const at = still ? Infinity : performance.now();
  const shown = all.filter((a) => (tracks.get(a.id)?.launch ?? 0) <= at);
  const width = swarm?.run?.width ?? fleet?.width ?? null;
  const t = swarm?.totals;
  const climb = el > 700 || still;
  const pages = shown.filter((a) => a.status === 'done' || a.status === 'cached').length;
  const recalled = shown.filter((a) => a.status === 'cached').length;
  const projects = t?.projects ?? shown.reduce((s, a) => s + (a.found?.projects ?? 0), 0);
  const cells: [string, number | null | undefined][] = [
    ['people', t?.people], ['events', t?.events], ['projects', projects], ['ties', graph ? graph.edges.length : null], ['pages read', pages],
  ];
  const run = swarm?.run;
  const model = run?.model ?? all.find((a) => a.model)?.model ?? null;
  const where = run?.gpuLabel ?? null;
  const total = run?.maxWidth ?? fleet?.width ?? 0;
  const inUse = run?.inUse ?? fleet?.totals.active ?? null;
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
          <h1>{width != null ? <>Dispatching <span className="tnum">{width}</span> agents</> : 'Dispatching agents'}</h1>
          <p>Reading the public web for {first}{recalled > 0 ? `, with ${plural(recalled, 'page')} already in memory` : ''}.</p>
          {el >= LAUNCH_MAX_MS && <p className="ln-hold">Your doors open as soon as the first results are in.</p>}
        </div>
        {fleet && total > 0 ? <Banks fleet={fleet} total={total} boot={el < 2400 && !still} /> : all.length > 0 && (
          <ol className="ln-agents">{shown.slice(0, 160).map((a) => <li key={a.id} className={`s-${a.status}`} />)}</ol>
        )}
        <div className="ln-counts">
          {cells.filter(([, v]) => v != null).map(([k, v]) => (
            <div key={k}><b className="tnum"><Counter value={climb ? (v as number) : 0} /></b><span>{k}</span></div>
          ))}
        </div>
        <Sites agents={shown} />
        {(where || fleet) && (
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
