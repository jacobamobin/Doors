'use client';
/**
 * The agents view: every agent behind this session on one calm screen while the world builds, and again from the
 * dock or the Agents row. A plain header (how many agents are working, and a few counts), then every agent as a
 * row with what it is doing in plain words and the latest activity beside them (Fleet.tsx); clicking an agent
 * opens everything it did (AgentSheet.tsx). A run that reports no lanes shows the sources ring instead.
 *
 * Every number in the header and the dock comes from counts.ts through useRun, the same as every other screen.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRooms } from '@/state/store';
import { Counter } from '../Panels';
import { cleanMsg } from '../format';
import { COLLAPSE_MS, useLaunches } from './Swarm';
import type { Swarm, SwarmAgent } from './data';
import { FleetBoard, fmtLeft } from './Fleet';
import { SourceRings } from './SourceRings';
import { useLifetimeCalls, useRun } from './useRun';
import { useImg } from '../useImg';
import { initials, portraitSrc } from '@/world/atlas';
import './agents.css';
import './agents-view.css';

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const plural = (v: number, one: string, many = one + 's') => `${v} ${v === 1 ? one : many}`;
export const outcome = (a: SwarmAgent) => {
  if (a.status === 'running' || a.status === 'queued' || a.status === 'extracting') return null;
  if (a.status === 'failed') return 'could not read';
  const f = a.found;
  if (!f) return null;
  const bits = [f.people ? plural(f.people, 'person', 'people') : null, f.events ? plural(f.events, 'event') : null, f.projects ? plural(f.projects, 'project') : null].filter(Boolean);
  return bits.length ? bits.join(', ') : null;
};
/** the page's own name: the server's title, else its label without the verb */
export const pageTitle = (a: SwarmAgent) => a.shortTitle ?? a.title ?? (cleanMsg(a.label).replace(/^(Reading|Read|Searching for)\s+/i, '').replace(/^[A-Za-z]+:\s*/, '') || a.label);

/** the dock says "Finishing" only this close to the run's deadline (or once the server says it is ending) */
const FINISHING_MS = 15_000;

/** After the map opens the run keeps going: a docked strip with your photo and one plain line; a click opens the agents view. */
export function SwarmDock({ swarm }: { swarm: Swarm }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const worked = useRef<number | string | null>(null);
  const graph = useRooms((s) => s.graph);
  const picked = useRooms((s) => s.picked);
  const name = useRooms((s) => s.name);
  const run = swarm.run;
  const t = swarm.totals;
  const { counts, fleet } = useRun(swarm);
  // The server's run is the truth. Once it says the run is ending (active: false), only agents it still
  // reports at work keep the dock up (lanes the event stream never saw close do not). Before that,
  // anything running, or a run with time left, is live.
  const ending = run?.active === false;
  const serverBusy = (run?.inUse ?? 0) > 0;
  const streamBusy = t.running > 0 || (!!fleet && fleet.totals.active > 0);
  const busy = ending ? serverBusy : streamBusy || serverBusy;
  const endsAt = Math.max(run?.endsAt ?? 0, fleet?.endsAt ?? 0) || null;
  const left = endsAt != null && endsAt > now;
  const live = busy || (!ending && left);
  useEffect(() => { if (!live) return; const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, [live]);
  const you = useImg(portraitSrc(picked?.photoUrl ?? (graph ? graph.people[graph.meId]?.photoUrl ?? null : null), 96));
  if (!live && !open) return null;
  const working = counts.working ?? 0;
  // once any agent has worked in this run it never goes back to "Dispatching": a moment with none at work
  // mid-run is "Between pages"
  const runKey = run?.startedAt ?? 'run';
  if (working > 0 || (fleet?.totals.fetches ?? 0) > 0) worked.current = runKey;
  const hasWorked = worked.current === runKey;
  const state: 'start' | 'read' | 'gap' | 'end' = ending || (endsAt != null && endsAt - now < FINISHING_MS) ? 'end' : working > 0 ? 'read' : hasWorked ? 'gap' : 'start';
  const label = state === 'end' ? 'Finishing' : state === 'read' ? 'Still reading' : state === 'gap' ? 'Between pages' : counts.agents != null ? `Dispatching ${counts.agents} agents` : 'Dispatching agents';
  const line = counts.agents == null ? `${counts.pages.toLocaleString('en-CA')} pages read` : working > 0 ? `${working} of ${counts.agents} agents working` : `${counts.agents} agents`;
  return (
    <>
      {live && typeof document !== 'undefined' && createPortal(
        <button type="button" className="sw-dock agd" onClick={() => setOpen(true)} aria-label={`${label}: ${line}. Open the agents`}>
          <span className="agd-you" aria-hidden>{you ? <img src={you} alt="" draggable={false} /> : initials(name || 'You')}</span>
          <b>{label}</b>
          {state !== 'start' && <span className="tnum">{line}</span>}
          {endsAt != null && endsAt > now && <span className="tnum">{fmtLeft(endsAt - now)} left</span>}
        </button>,
        document.body,
      )}
      {open && <SwarmStage swarm={swarm} onClose={() => setOpen(false)} />}
    </>
  );
}

export function SwarmStage({ swarm, folding = false, onClose, onSkip, replay = false }: { swarm: Swarm; folding?: boolean; onClose?: () => void; onSkip?: () => void; replay?: boolean }) {
  const still = useMemo(reduced, []);
  // a replay starts every agent over, so the reveal plays again with the same data
  const agents = swarm.agents;
  const tracks = useLaunches(agents, replay);
  const [now, setNow] = useState(() => performance.now());
  const [wall, setWall] = useState(() => Date.now());
  const { counts, fleet } = useRun(swarm);
  const lifetime = useLifetimeCalls();
  // the agents view only needs its countdown each second; the ring paces its reveal on this clock
  const slow = !!fleet;
  useEffect(() => { const id = setInterval(() => { setNow(performance.now()); setWall(Date.now()); }, slow ? 1000 : 160); return () => clearInterval(id); }, [slow]);
  useEffect(() => {
    if (!onClose) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  if (typeof document === 'undefined') return null;
  const working = counts.working ?? 0;
  const endsAt = fleet?.endsAt ?? swarm.run?.endsAt ?? null;
  const title = counts.agents == null ? 'What your agents read' : working > 0 ? `${working} of ${counts.agents} agents working` : `${counts.agents} agents read for you`;
  // a count is shown once it is above zero, never as a 0
  const cells = ([['pages read', counts.pages], [counts.sites === 1 ? 'site' : 'sites', counts.sites], ['people found', counts.people ?? 0]] as [string, number][]).filter(([, v]) => v > 0);
  return createPortal(
    <section className={`sw-stage agv ${folding ? 'folding' : ''} ${replay ? 'replay' : ''}`} aria-label="Agents reading the public web" style={{ ['--fold-ms' as string]: `${COLLAPSE_MS}ms` }}>
      <header className="agv-hd">
        <div className="agv-title">
          <h2 className="tnum">{title}</h2>
          <p>
            Reading the public web on an open model running on Canadian GPUs.
            {endsAt != null && endsAt > wall ? <span className="tnum"> {fmtLeft(endsAt - wall)} left.</span> : null}
            {fleet?.mock ? ' Mock data.' : ''}
          </p>
        </div>
        <dl className="agv-counts">
          {cells.map(([k, v]) => <div key={k}><dd className="tnum"><Counter value={v} /></dd><dt>{k}</dt></div>)}
          {lifetime != null && <div><dd className="tnum">{lifetime.toLocaleString('en-CA')}</dd><dt>model calls, all time</dt></div>}
        </dl>
        {onSkip && <button type="button" className="btn sm" onClick={onSkip}>Skip ahead</button>}
        {onClose && <button type="button" className="as-x" onClick={onClose} aria-label="Close the agents"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg><span>Close</span><kbd>Esc</kbd></button>}
      </header>
      {fleet ? <FleetBoard fleet={fleet} /> : (
        <div className="agv-rings"><SourceRings agents={agents} tracks={tracks} now={still ? Infinity : now} profiles={swarm.profiles} profilesRead={swarm.totals.profilesRead} /></div>
      )}
    </section>,
    document.body,
  );
}
