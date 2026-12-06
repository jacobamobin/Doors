'use client';
/**
 * The swarm stage: every real agent behind this session on one screen while the world builds (and
 * again from the Agents row). Sources are hubs, clustered by domain with their live page counts; each
 * agent is a node between its source and your world, its ring saying what it is doing and its core
 * coloured by what it found; light streams from a source into an agent while it reads, and what it
 * found flows on into your world. Beside it, a feed with one line per page read, each linking to the
 * real page, and running totals. Everything shown comes from /swarm and the session's own stream.
 *
 * Drawn as one instanced call (stage-gpu.ts: WebGPU, else WebGL2), links on a 2D canvas under it;
 * 2D only when neither GPU path works. Reduced motion shows the feed and the source list, no canvas.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRooms } from '@/state/store';
import { Counter } from '../Panels';
import { cleanMsg } from '../format';
import { COLLAPSE_MS, useLaunches, type Track } from './Swarm';
import type { Swarm, SwarmAgent } from './data';
import { FleetBoard, FleetMeters, fleetWorking, useFleet } from './Fleet';
import { SourceRings } from './SourceRings';

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const plural = (v: number, one: string, many = one + 's') => `${v} ${v === 1 ? one : many}`;
export const outcome = (a: SwarmAgent) => {
  if (a.status === 'running' || a.status === 'queued' || a.status === 'extracting') return null;
  if (a.status === 'failed') return 'could not read';
  const f = a.found;
  if (!f) return null;
  const bits = [f.people ? plural(f.people, 'person', 'people') : null, f.events ? plural(f.events, 'event') : null, f.projects ? plural(f.projects, 'project') : null].filter(Boolean);
  return bits.length ? bits.join(', ') : 'no new names';
};
/** the page's own name: the server's title, else its label without the verb */
export const pageTitle = (a: SwarmAgent) => a.shortTitle ?? a.title ?? (cleanMsg(a.label).replace(/^(Reading|Read|Searching for)\s+/i, '').replace(/^[A-Za-z]+:\s*/, '') || a.label);

const fmtTokens = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${Math.round(v / 1e3)}k` : v.toLocaleString('en-CA'));
const fmtLeft = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/** the dock says "Finishing" only this close to the run's deadline (or once the server says it is ending) */
const FINISHING_MS = 15_000;

/** After the map opens the run keeps going: a docked strip with its live counters; a click opens the stage. */
export function SwarmDock({ swarm }: { swarm: Swarm }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const worked = useRef<number | string | null>(null);
  const graph = useRooms((s) => s.graph);
  const run = swarm.run;
  const t = swarm.totals;
  const fleet = useFleet(swarm);
  // The server's run is the truth. Once it says the run is ending (active: false), only slots it still
  // reports in use keep the dock up (lanes the event stream never saw close do not). Before that,
  // anything running, or a run with time left, is live.
  const ending = run?.active === false;
  const serverBusy = (run?.inUse ?? 0) > 0;
  const streamBusy = t.running > 0 || (!!fleet && fleet.totals.active > 0);
  const busy = ending ? serverBusy : streamBusy || serverBusy;
  const endsAt = Math.max(run?.endsAt ?? 0, fleet?.endsAt ?? 0) || null;
  const left = endsAt != null && endsAt > now;
  const live = busy || (!ending && left);
  useEffect(() => { if (!live) return; const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, [live]);
  if (!live && !open) return null;
  // what the run is doing: starting (no slot in use yet), reading, or finishing (the server says it is
  // ending, or its last seconds)
  // the run's width can narrow under load while slots it already started are still draining (the server
  // then reports more slots in use than its width): the denominator is never below what is working.
  // Lanes only the event stream still counts never raise it past the server's own figures.
  const seen = Math.max(fleet ? fleet.totals.active : t.running, run?.inUse ?? 0);
  const rawWidth = run?.width ?? fleet?.width ?? null;
  const working = rawWidth != null ? Math.min(seen, Math.max(rawWidth, run?.inUse ?? 0)) : seen;
  const width = rawWidth != null ? Math.max(rawWidth, working) : null;
  // once any agent has worked in this run it never goes back to "Dispatching": a moment with no slot
  // in use mid-run is "Between pages"
  const runKey = run?.startedAt ?? 'run';
  if (working > 0 || (fleet?.totals.fetches ?? 0) > 0) worked.current = runKey;
  const hasWorked = worked.current === runKey;
  const state: 'start' | 'read' | 'gap' | 'end' = ending || (endsAt != null && endsAt - now < FINISHING_MS) ? 'end' : working > 0 ? 'read' : hasWorked ? 'gap' : 'start';
  const label = state === 'end' ? 'Finishing' : state === 'read' ? 'Still reading' : state === 'gap' ? 'Between pages' : width != null ? `Dispatching ${width} agents` : 'Dispatching agents';
  const pages = swarm.agents.filter((a) => a.status === 'done' || a.status === 'cached').length;
  return (
    <>
      {live && typeof document !== 'undefined' && createPortal(
        fleet ? (
          <button type="button" className="sw-dock big" onClick={() => setOpen(true)} aria-label="Open the live agents">
            <span className={`swd-live s-${state}`}><span className="sw-pdot live" />{label}</span>
            <span className="swd-main"><b className="tnum"><Counter value={working} /></b><span>of <b className="tnum">{width ?? Math.max(fleet.width, working)}</b> agents working<small>on {run?.gpuLabel ?? 'TELUS GPUs'}</small></span></span>
            <span className="swd-c"><b className="tnum">{fmtTokens(run?.tokens ?? fleet.totals.tokens)}</b> tokens</span>
            <span className="swd-c"><b className="tnum"><Counter value={fleet.totals.fetches} /></b> pages</span>
            <span className="swd-c"><b className="tnum"><Counter value={fleet.totals.verified} /></b> verified ties</span>
            {fleet.endsAt != null && <span className="swd-c"><b className="tnum">{fmtLeft(fleet.endsAt - now)}</b> left</span>}
          </button>
        ) :
        <button type="button" className="sw-dock big" onClick={() => setOpen(true)} aria-label="Open the live agents">
          <span className={`swd-live s-${state}`}><span className="sw-pdot live" />{label}</span>
          <span className="swd-main"><b className="tnum"><Counter value={working} /></b><span>of <b className="tnum"><Counter value={width ?? t.agents} /></b> agents working</span></span>
          <span className="swd-c"><b className="tnum"><Counter value={pages} /></b> pages</span>
          {run?.tokens != null && <span className="swd-c"><b className="tnum">{fmtTokens(run.tokens)}</b> tokens</span>}
          {graph && <span className="swd-c"><b className="tnum"><Counter value={graph.edges.length} /></b> ties</span>}
          {run?.endsAt != null && <span className="swd-c"><b className="tnum">{fmtLeft(run.endsAt - now)}</b> left</span>}
        </button>,
        document.body,
      )}
      {open && <SwarmStage swarm={swarm} onClose={() => setOpen(false)} />}
    </>
  );
}

function Totals({ swarm, visible }: { swarm: Swarm; visible: SwarmAgent[] }) {
  const graph = useRooms((s) => s.graph);
  const t = swarm.totals;
  const pages = visible.filter((a) => a.status === 'done' || a.status === 'cached').length;
  const projects = t.projects ?? visible.reduce((s, a) => s + (a.found?.projects ?? 0), 0);
  const ties = graph ? graph.edges.length : null;
  const cells: [string, number | null][] = [['agents', visible.length], ['pages read', pages], ['people', t.people], ['events', t.events], ['projects', projects], ['ties', ties], ['tokens', swarm.run?.tokens ?? null]];
  return (
    <div className="sw-totals">
      {cells.filter(([, v]) => v != null).map(([k, v]) => (
        <div key={k} className="swt"><b className="tnum"><Counter value={v!} /></b><span>{k}</span></div>
      ))}
    </div>
  );
}

export function SwarmStage({ swarm, folding = false, onClose, onSkip, replay = false }: { swarm: Swarm; folding?: boolean; onClose?: () => void; onSkip?: () => void; replay?: boolean }) {
  const still = useMemo(reduced, []);
  // a replay starts every agent over, so the reveal plays again with the same data
  const agents = swarm.agents;
  const tracks = useLaunches(agents, replay);
  const [now, setNow] = useState(() => performance.now());
  const [wall, setWall] = useState(() => Date.now());
  const fleet = useFleet(swarm);
  // the fleet view only needs its countdown each second; the page view paces its reveal on this clock
  const slow = !!fleet;
  useEffect(() => { const id = setInterval(() => { setNow(performance.now()); setWall(Date.now()); }, slow ? 1000 : 160); return () => clearInterval(id); }, [slow]);
  // reduced motion: everything is shown at once
  const at = still ? Infinity : now;
  const visible = agents.filter((a) => (tracks.get(a.id)?.launch ?? 0) <= at);
  const running = visible.filter((a) => a.status === 'running' || a.status === 'extracting').length;
  useEffect(() => {
    if (!onClose) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  if (typeof document === 'undefined') return null;
  if (fleet) return createPortal(
    <section className={`sw-stage fleet ${folding ? 'folding' : ''}`} aria-label="Agents working on TELUS GPUs" style={{ ['--fold-ms' as string]: `${COLLAPSE_MS}ms` }}>
      <header className="sws-hd">
        <div className="sws-title">
          <span className={`sw-pdot ${fleetWorking(fleet, swarm.run?.inUse) ? 'live' : ''}`} />
          <b>{fleetWorking(fleet, swarm.run?.inUse) ? `${fleetWorking(fleet, swarm.run?.inUse)} agents working for you` : `${fleet.width} agents searched and read for you`}</b>
          {fleet.mock && <span className="flt-mock">mock data</span>}
        </div>
        <FleetMeters fleet={fleet} now={wall} inUse={swarm.run?.inUse} run={swarm.run} />
        {onSkip && <button type="button" className="btn sm sws-btn" onClick={onSkip}>Skip ahead</button>}
        {onClose && <button type="button" className="sws-x" onClick={onClose} aria-label="Close the swarm"><svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></button>}
      </header>
      <FleetBoard fleet={fleet} />
    </section>,
    document.body,
  );
  return createPortal(
    <section className={`sw-stage ${folding ? 'folding' : ''} ${replay ? 'replay' : ''}`} aria-label="Agents reading the public web" style={{ ['--fold-ms' as string]: `${COLLAPSE_MS}ms` }}>
      <header className="sws-hd">
        <div className="sws-title">
          <span className={`sw-pdot ${running ? 'live' : ''}`} />
          <b>{running ? `${running} agent${running === 1 ? '' : 's'} reading the public web` : 'Agents that read the public web for you'}</b>
        </div>
        <Totals swarm={swarm} visible={visible} />
        {onSkip && <button type="button" className="btn sm sws-btn" onClick={onSkip}>Skip ahead</button>}
        {onClose && <button type="button" className="sws-x" onClick={onClose} aria-label="Close the swarm"><svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></button>}
      </header>
      <div className="sws-body rings">
        <SourceRings agents={agents} tracks={tracks} now={at} profiles={swarm.profiles} />
      </div>
    </section>,
    document.body,
  );
}

