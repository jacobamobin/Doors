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
import { createStageRenderer, FLOATS, MAX_INSTANCES, type StageRenderer } from './stage-gpu';
import { COLLAPSE_MS, useLaunches, type Track } from './Swarm';
import type { Swarm, SwarmAgent } from './data';
import { FleetBoard, FleetMeters, useFleet } from './Fleet';

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const ease = (t: number) => 1 - (1 - t) ** 3;
const clamp = (t: number) => Math.max(0, Math.min(1, t));
const MAX_HUBS = 8;
const FLY_MS = 520;
const SPARK_MS = 900;

const found = (a: SwarmAgent) => (a.found ? a.found.people + a.found.events + (a.found.projects ?? 0) : 0);
const yieldOf = (a: SwarmAgent) => clamp(Math.log2(1 + found(a)) / Math.log2(25));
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
export const pageTitle = (a: SwarmAgent) => a.title ?? (cleanMsg(a.label).replace(/^(Reading|Read|Searching for)\s+/i, '').replace(/^[A-Za-z]+:\s*/, '') || a.label);

interface Hub { key: string; label: string; host: string; hue: number; x: number; y: number; agents: SwarmAgent[] }

/** Source clusters by domain, biggest first; the smallest fold into "Other sites" past MAX_HUBS. */
function clusters(agents: SwarmAgent[]): { key: string; label: string; host: string; agents: SwarmAgent[] }[] {
  const by = new Map<string, SwarmAgent[]>();
  for (const a of agents) (by.get(a.source) ?? by.set(a.source, []).get(a.source)!).push(a);
  let list = [...by].map(([key, as]) => {
    const hosts = new Map<string, number>();
    for (const a of as) if (a.host) hosts.set(a.host, (hosts.get(a.host) ?? 0) + 1);
    const host = [...hosts].sort((x, y) => y[1] - x[1])[0]?.[0] ?? key.toLowerCase();
    return { key, label: key, host, agents: as };
  }).sort((a, b) => b.agents.length - a.agents.length);
  if (list.length > MAX_HUBS) {
    const rest = list.slice(MAX_HUBS - 1);
    list = [...list.slice(0, MAX_HUBS - 1), { key: '~other', label: 'Other sites', host: `${rest.length} sites`, agents: rest.flatMap((r) => r.agents) }];
  }
  return list;
}

function DomainChip({ host, hue, label }: { host: string; hue: number; label?: string }) {
  return (
    <span className="dchip">
      <i data-h={hue.toFixed(2)}>{(label ?? host).replace(/^~/, '').charAt(0).toUpperCase()}</i>
      <span>{host}</span>
    </span>
  );
}

/** The feed: one line per page, newest first, each a link to the page it read. */
function Feed({ agents, tracks, hueOf, now }: { agents: SwarmAgent[]; tracks: Map<string, Track>; hueOf: (a: SwarmAgent) => number; now: number }) {
  const shown = agents
    .filter((a) => (tracks.get(a.id)?.launch ?? 0) <= now)
    .sort((a, b) => (tracks.get(b.id)?.launch ?? 0) - (tracks.get(a.id)?.launch ?? 0) || Number(b.status === 'running') - Number(a.status === 'running'))
    .slice(0, 80);
  return (
    <ol className="sw-feed" aria-label="Pages read">
      {shown.map((a) => {
        const out = outcome(a);
        const body = (
          <>
            <DomainChip host={a.host ?? a.source} hue={hueOf(a)} />
            <span className="sf-t">{pageTitle(a)}</span>
            <span className="sf-o">
              {a.status === 'cached' ? <><em className="sw-mem">memory</em> Recalled{out ? ` · ${out}` : ''}</> : a.status === 'running' || a.status === 'extracting' ? <span className="sf-live">Reading</span> : a.status === 'queued' ? 'Waiting' : out}
            </span>
          </>
        );
        return (
          <li key={a.id} className={`sf-row s-${a.status}`}>
            {a.url ? <a href={a.url} target="_blank" rel="noreferrer" title={a.url}>{body}</a> : <div>{body}</div>}
          </li>
        );
      })}
    </ol>
  );
}

const STATE_WORD: Record<SwarmAgent['status'], string> = { queued: 'waiting', running: 'reading', extracting: 'extracting', done: 'done', failed: 'failed', cached: 'recalled' };

/**
 * The live run's lanes: as many as the run has now (read from the data, it can narrow under load),
 * each showing the agent it holds: role, the page, its state and what it found. When a lane hands
 * over to its next agent the cell turns over.
 */
function Lanes({ agents, width }: { agents: SwarmAgent[]; width: number }) {
  const lanes: (SwarmAgent | null)[] = Array.from({ length: width }, () => null);
  const rank = (a: SwarmAgent) => (a.status === 'running' || a.status === 'extracting' ? 2 : 1) * 1e13 + (a.startedAt ?? 0);
  // core numbers lanes from 1; an older run from 0
  const base = agents.some((a) => a.slot === 0) ? 0 : 1;
  for (const a of agents) {
    const i = a.slot == null ? -1 : a.slot - base;
    if (i < 0 || i >= width) continue;
    const cur = lanes[i];
    if (!cur || rank(a) > rank(cur)) lanes[i] = a;
  }
  const busy = lanes.filter((a) => a && (a.status === 'running' || a.status === 'extracting')).length;
  const cell = (a: SwarmAgent | null, i: number) => (
    <li key={i} className={`swl ${a ? `s-${a.status}` : 'idle'}`} title={a ? `${a.role ?? a.kind} · ${a.host ?? a.source} · ${pageTitle(a)}${outcome(a) ? ` · ${outcome(a)}` : ''}` : 'idle'}>
      {a ? (
        <div className="swl-in" key={a.id}>
          <span className="swl-hd"><i /><b>{a.role ?? a.kind}</b><span>{STATE_WORD[a.status]}</span></span>
          {a.url ? <a className="swl-pg" href={a.url} target="_blank" rel="noreferrer">{a.host ?? a.source} · {pageTitle(a)}</a> : <span className="swl-pg">{a.host ?? a.source} · {pageTitle(a)}</span>}
          {outcome(a) && <span className="swl-f">{outcome(a)}</span>}
        </div>
      ) : <span className="swl-idle">{String(i + 1).padStart(2, '0')} idle</span>}
    </li>
  );
  // many lanes: one tile per lane at a glance (role colour, lit while it reads), then the busy ones in full
  const dense = width > 16;
  const detail = dense ? lanes.map((a, i) => [a, i] as const).filter(([a]) => a && (a.status === 'running' || a.status === 'extracting')).slice(0, 8) : lanes.map((a, i) => [a, i] as const);
  return (
    <div className="sw-lanes">
      <div className="sws-side-hd">Lanes<small className="tnum">{busy} of {width} reading</small></div>
      {dense && (
        <ol className="swl-tiles" style={{ gridTemplateColumns: `repeat(${Math.min(16, Math.ceil(Math.sqrt(width * 2)))}, 1fr)` }}>
          {lanes.map((a, i) => (
            <li key={i + (a?.id ?? '')} className={`swt-t ${a ? `s-${a.status}` : 'idle'}`}
              title={a ? `Lane ${i + 1}: ${a.role ?? a.kind} · ${STATE_WORD[a.status]} · ${a.host ?? a.source} · ${pageTitle(a)}` : `Lane ${i + 1}: idle`} />
          ))}
        </ol>
      )}
      <ol className="swl-grid">{detail.map(([a, i]) => cell(a, i))}</ol>
    </div>
  );
}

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
  const groups = useMemo(() => clusters(agents), [agents]);
  const hueOf = useMemo(() => {
    const m = new Map<string, number>();
    groups.forEach((g, i) => { for (const a of g.agents) m.set(a.id, i / Math.max(1, groups.length)); });
    return (a: SwarmAgent) => m.get(a.id) ?? 0;
  }, [groups]);
  // reduced motion: everything is shown at once
  const at = still ? Infinity : now;
  const visible = agents.filter((a) => (tracks.get(a.id)?.launch ?? 0) <= at);
  const running = visible.filter((a) => a.status === 'running' || a.status === 'extracting').length;
  // lanes only when the run reports them; their number comes from the data
  const laneWidth = swarm.run?.width ?? (agents.some((a) => a.slot != null) ? Math.max(...agents.map((a) => a.slot ?? 0)) + (agents.some((a) => a.slot === 0) ? 1 : 0) : 0);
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
          <span className={`sw-pdot ${fleet.totals.active ? 'live' : ''}`} />
          <b>{fleet.totals.active ? `${fleet.totals.active} agents searching and reading for you` : `${fleet.width} agents searched and read for you`}</b>
          {fleet.mock && <span className="flt-mock">mock data</span>}
        </div>
        <FleetMeters fleet={fleet} now={wall} />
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
      <div className="sws-body">
        {still ? (
          <div className="sws-still">
            {groups.map((g, i) => <div key={g.key} className="sws-src"><DomainChip host={g.host} hue={i / Math.max(1, groups.length)} label={g.label} /><span className="tnum">{plural(g.agents.length, 'page')}</span></div>)}
          </div>
        ) : <StageCanvas agents={agents} tracks={tracks} groups={groups} folding={folding} />}
        <aside className="sws-side">
          {laneWidth > 0 && <Lanes agents={agents} width={laneWidth} />}
          <div className="sws-side-hd">Pages read<small>{plural(visible.filter((a) => a.url).length, 'link')}</small></div>
          <Feed agents={agents} tracks={tracks} hueOf={hueOf} now={at} />
        </aside>
      </div>
    </section>,
    document.body,
  );
}

const STATUS_CODE: Record<SwarmAgent['status'], number> = { queued: 0, running: 1, done: 2, failed: 3, cached: 4, extracting: 5 };

function StageCanvas({ agents, tracks, groups, folding }: { agents: SwarmAgent[]; tracks: Map<string, Track>; groups: ReturnType<typeof clusters>; folding: boolean }) {
  const wrap = useRef<HTMLDivElement>(null);
  const gpuCv = useRef<HTMLCanvasElement>(null);
  const glCv = useRef<HTMLCanvasElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const [hubs, setHubs] = useState<Hub[]>([]);
  const [core, setCore] = useState<{ x: number; y: number; r: number } | null>(null);
  const [tier, setTier] = useState<string>('');
  const live = useRef({ agents, groups, folding, foldAt: 0 });
  live.current.agents = agents;
  live.current.groups = groups;
  if (folding && !live.current.folding) live.current.foldAt = performance.now();
  live.current.folding = folding;
  const people = useRooms((s) => (s.graph ? Object.keys(s.graph.people).length - 1 : 0));

  useEffect(() => {
    let raf = 0, stop = false;
    let gpu: StageRenderer | null = null;
    let w = 0, h = 0, dpr = 1;
    const data = new Float32Array(MAX_INSTANCES * FLOATS);
    let layoutKey = '';
    let hubPos: Hub[] = [];
    const slot = new Map<string, { x: number; y: number; hub: Hub }>();
    let ar = 8;
    let corePos = { x: 0, y: 0, r: 30 };
    const resize = () => {
      const el = wrap.current;
      if (!el) return;
      w = el.clientWidth; h = el.clientHeight; dpr = Math.min(2, window.devicePixelRatio || 1);
      for (const c of [gpuCv.current, glCv.current, cv.current]) if (c) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.width = w + 'px'; c.style.height = h + 'px'; }
      layoutKey = '';
    };
    resize();
    const ro = new ResizeObserver(resize);
    if (wrap.current) ro.observe(wrap.current);
    const prefer = new URLSearchParams(location.search).get('swarm') as 'webgl' | '2d' | null;
    if (gpuCv.current && glCv.current) void createStageRenderer(gpuCv.current, glCv.current, prefer ?? undefined).then((r) => {
      if (stop) { r?.destroy(); return; }
      gpu = r;
      const t = r?.kind ?? '2d';
      setTier(t);
      if (wrap.current) wrap.current.dataset.gpu = t;
    });

    const layout = () => {
      const { groups, agents } = live.current;
      const key = `${w}x${h}|${groups.map((g) => g.key + g.agents.length).join(',')}`;
      if (key === layoutKey) return;
      layoutKey = key;
      const cx = w * 0.5, cy = h * 0.53;
      corePos = { x: cx, y: cy, r: Math.max(26, Math.min(w, h) * 0.065) };
      // a wheel round your world: each source owns a sector sized by its pages, its hub outside the rim,
      // its agents filling the sector between the hub and the core
      const K = Math.max(1, groups.length);
      const half = Math.min(w, h) / 2;
      const Rh = half * 0.82, R0 = corePos.r * 2.1, R1 = half * 0.66;
      const gap = Math.min(0.12, 1.2 / K);
      const minSpan = 0.32;
      const free = Math.PI * 2 - gap * K;
      const raw = groups.map((g) => Math.max(minSpan, (g.agents.length / Math.max(1, agents.length)) * free));
      const scale = free / raw.reduce((x, y) => x + y, 0);
      let a0 = -Math.PI / 2 - (raw[0] * scale) / 2;
      const sectors = groups.map((g, i) => { const span = raw[i] * scale; const s0 = a0; a0 += span + gap; return { s0, span }; });
      hubPos = groups.map((g, i) => {
        const mid = sectors[i].s0 + sectors[i].span / 2;
        return { ...g, hue: i / K, x: cx + Math.cos(mid) * Rh * (w > h ? 1.12 : 1), y: cy + Math.sin(mid) * Rh };
      });
      // one node size for all, from the most crowded sector
      const per = Math.min(...groups.map((g, i) => (sectors[i].span / 2) * (R1 * R1 - R0 * R0) / Math.max(1, g.agents.length)));
      ar = Math.max(3.6, Math.min(11, Math.sqrt(per) * 0.36));
      slot.clear();
      hubPos.forEach((hb, i) => {
        const m = hb.agents.length, { s0, span } = sectors[i];
        const pad = Math.min(span * 0.12, ar * 2 / R1);
        hb.agents.forEach((a, j) => {
          const t = (j + 0.5) / Math.max(1, m);
          const r = Math.sqrt(R0 * R0 + t * (R1 * R1 - R0 * R0));
          const ang = s0 + pad + ((j * 0.6180339887) % 1) * (span - 2 * pad);
          slot.set(a.id, { x: cx + Math.cos(ang) * r * (w > h ? 1.12 : 1), y: cy + Math.sin(ang) * r, hub: hb });
        });
      });
      setHubs(hubPos.map((x) => ({ ...x })));
      setCore({ ...corePos });
    };

    let delivered = 0;
    const frame = () => {
      if (stop) return;
      raf = requestAnimationFrame(frame);
      if (!w || !h) return;
      layout();
      const now = performance.now();
      const t = now / 1000;
      const { agents, folding, foldAt } = live.current;
      const fold = folding ? ease(clamp((now - foldAt) / COLLAPSE_MS)) : 0;
      const keep = 1 - fold;
      let n = 0;
      const push = (x: number, y: number, r: number, kind: number, p: number, yv: number, s: number, a: number) => {
        if (n >= MAX_INSTANCES) return;
        const o = n++ * FLOATS;
        data[o] = x * dpr; data[o + 1] = y * dpr; data[o + 2] = r * dpr; data[o + 3] = kind; data[o + 4] = p; data[o + 5] = yv; data[o + 6] = s; data[o + 7] = a;
      };
      const ctx = cv.current?.getContext('2d');
      if (ctx) { ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h); }
      const links: number[] = [];
      const sparks: number[] = [];
      let arrived = 0;
      // hubs
      for (const hb of hubPos) {
        const done = hb.agents.filter((a) => a.status === 'done' || a.status === 'cached' || a.status === 'failed').length;
        push(hb.x + (corePos.x - hb.x) * fold, hb.y + (corePos.y - hb.y) * fold, 21 * keep + 2, 1, hb.agents.length ? done / hb.agents.length : 0, hb.hue, 0, keep);
      }
      // agents
      for (const a of agents) {
        const tr = tracks.get(a.id), sl = slot.get(a.id);
        if (!tr || !sl || tr.launch > now) continue;
        const k = ease(clamp((now - tr.launch) / FLY_MS));
        let x = sl.hub.x + (sl.x - sl.hub.x) * k, y = sl.hub.y + (sl.y - sl.hub.y) * k;
        x += (corePos.x - x) * fold; y += (corePos.y - y) * fold;
        const st = STATUS_CODE[a.status];
        const doneAt = tr.cached ? tr.launch + FLY_MS * 0.7 : tr.doneAt;
        const ringP = st === 2 ? ease(clamp((now - (doneAt ?? now)) / 380)) : 1;
        push(x, y, ar * (0.5 + 0.5 * k), 0, ringP, yieldOf(a), st, Math.min(1, k * 1.5) * keep);
        links.push(sl.hub.x, sl.hub.y, x, y, a.status === 'failed' ? 0 : 1);
        if (fold > 0) continue;
        // reading: light streams from the source into the agent
        if (a.status === 'running' || a.status === 'extracting') {
          for (let i = 0; i < 3; i++) {
            const p = ((now / 760) + i / 3 + (a.id.charCodeAt(0) % 7) / 7) % 1;
            sparks.push(sl.hub.x + (x - sl.hub.x) * p, sl.hub.y + (y - sl.hub.y) * p - Math.sin(p * Math.PI) * 10, 1, 0.9);
          }
        }
        // what it found flows on into your world
        const f = Math.min(8, found(a));
        if (f > 0 && doneAt != null) {
          for (let i = 0; i < f; i++) {
            const p = clamp((now - doneAt - i * 70) / SPARK_MS);
            if (p <= 0) continue;
            if (p >= 1) { arrived++; continue; }
            const e = ease(p);
            const mx = (x + corePos.x) / 2 + (y - corePos.y) * 0.18, my = (y + corePos.y) / 2 - (x - corePos.x) * 0.18;
            const qx = (1 - e) ** 2 * x + 2 * (1 - e) * e * mx + e * e * corePos.x, qy = (1 - e) ** 2 * y + 2 * (1 - e) * e * my + e * e * corePos.y;
            sparks.push(qx, qy, tr.cached ? 0 : 1, 1 - p * 0.3);
          }
        }
      }
      delivered = Math.max(delivered * 0.98, arrived);
      const total = agents.reduce((s, a) => s + Math.min(8, found(a)), 0) || 1;
      push(corePos.x, corePos.y, corePos.r * (1 + 0.15 * fold), 3, clamp(delivered / total), 0, 0, 1);
      for (let i = 0; i < sparks.length; i += 4) push(sparks[i], sparks[i + 1], 5, 2, 0, sparks[i + 2], 0, sparks[i + 3]);
      // links under the nodes: two batched strokes
      if (ctx) {
        for (const pass of [1, 0]) {
          ctx.beginPath();
          for (let i = 0; i < links.length; i += 5) if (links[i + 4] === pass) { ctx.moveTo(links[i], links[i + 1]); ctx.lineTo(links[i + 2], links[i + 3]); }
          ctx.strokeStyle = pass ? `rgba(212,85,42,${0.24 * keep})` : `rgba(20,20,30,${0.07 * keep})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        if (!gpu) draw2d(ctx, data, n);
      }
      if (gpu) gpu.draw(data, n, w, h, dpr, t);
    };
    raf = requestAnimationFrame(frame);
    return () => { stop = true; cancelAnimationFrame(raf); ro.disconnect(); gpu?.destroy(); };
  }, [tracks]);

  return (
    <div className="sws-cv" ref={wrap} data-tier={tier}>
      <canvas ref={cv} />
      <canvas ref={glCv} />
      <canvas ref={gpuCv} />
      {hubs.map((hb) => {
        const done = hb.agents.filter((a) => a.status === 'done' || a.status === 'cached').length;
        const live = hb.agents.filter((a) => a.status === 'running' || a.status === 'extracting').length;
        const below = hb.y > (core?.y ?? 0);
        return (
          <div key={hb.key} className={`sws-hub ${below ? 'below' : ''}`} style={{ left: hb.x, top: hb.y }}>
            <DomainChip host={hb.host} hue={hb.hue} label={hb.label} />
            <span className="tnum">{plural(done, 'page')}{live ? ` · ${live} reading` : ''}</span>
          </div>
        );
      })}
      {core && (
        <div className="sws-core" style={{ left: core.x, top: core.y + core.r * 1.35 + 6 }}>
          <b>Your world</b>
          {people > 0 && <span className="tnum">{plural(people, 'person', 'people')}</span>}
        </div>
      )}
    </div>
  );
}

/** the 2D fallback: the same instances as plain shapes */
function draw2d(ctx: CanvasRenderingContext2D, data: Float32Array, n: number) {
  const dpr = ctx.getTransform().a || 1;
  for (let i = 0; i < n; i++) {
    const o = i * FLOATS;
    const x = data[o] / dpr, y = data[o + 1] / dpr, r = data[o + 2] / dpr, kind = data[o + 3], p = data[o + 4], yv = data[o + 5], s = data[o + 6], a = data[o + 7];
    ctx.globalAlpha = a;
    // a light ground: orange for energy, greys for structure
    if (kind === 2) { ctx.fillStyle = yv > 0.5 ? '#d4552a' : '#9b9ba5'; ctx.beginPath(); ctx.arc(x, y, 2, 0, 6.283); ctx.fill(); continue; }
    if (kind === 3) {
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#b5431c'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill(); ctx.stroke();
      ctx.fillStyle = 'rgba(212,85,42,0.75)'; ctx.beginPath(); ctx.arc(x, y, r * 0.93 * Math.sqrt(p), 0, 6.283); ctx.fill(); continue;
    }
    if (kind === 1) { ctx.fillStyle = '#fff'; ctx.strokeStyle = p > 0 ? '#d4552a' : '#cfcfd4'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill(); ctx.stroke(); continue; }
    ctx.fillStyle = s === 0 ? '#ededef' : s === 3 ? '#f2e0dc' : s === 4 ? '#dedee2' : s === 1 || s === 5 ? '#fff' : yv > 0.4 ? '#d4552a' : yv > 0 ? '#eea585' : '#f6e1d7';
    ctx.strokeStyle = s === 1 || s === 5 ? '#b5431c' : s === 4 ? '#8c8c96' : s === 3 ? '#b0544a' : s === 0 ? '#b8b8bf' : '#d4552a';
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(x, y, r * 0.8, 0, 6.283 * (s === 2 ? p : 1)); ctx.fill(); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
