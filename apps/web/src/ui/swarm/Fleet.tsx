'use client';
/**
 * The live fleet on the swarm stage: every lane at once as its own tile, in halves by slot range (the endpoint does not say which GPU served a call), each tile
 * saying its goal, its current tool step and how many steps it has taken, lighting up when it saves a
 * verified finding. Leads handed between lanes through the frontier arc from the lane that found the
 * lead to the lane that took it. Hover a tile for its trace, click to keep it open. Live meters above,
 * the latest tool calls and findings across every lane below.
 */
import type React from 'react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { Counter } from '../Panels';
import type { Swarm } from './data';
import { createFleetBuilder, eventsFromLaneLines, eventsFromSwarm, fleetFromEvents, shortGoal, stepShort, stepText, type Fleet, type FleetBuilder, type FleetAgent, type FleetStep, type Tool } from './fleet-data';
import { countUntil, mockRun, type MockRun } from './fleet-mock';

const mockOn = () => typeof window !== 'undefined' && /[?&]fleet=mock\b/.test(window.location.search);
let mock: { run: MockRun; b: FleetBuilder; n: number } | null = null;
// one builder for the session's stream, shared by the stage and the dock; the stream only appends
let live: { first: unknown; b: FleetBuilder } | null = null;

function fromStream(evs: readonly unknown[]): FleetBuilder {
  if (!live || live.first !== evs[0] || live.b.read > evs.length) live = { first: evs[0], b: createFleetBuilder() };
  if (live.b.read < evs.length) live.b.add(evs);
  return live.b;
}

/** The fleet for this session, or null when the run reports no lanes. `?fleet=mock` stands in a mock run. */
export function useFleet(swarm: Swarm | null): Fleet | null {
  const evs = useRooms((s) => s.agentEvents);
  const isMock = useMemo(mockOn, []);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!isMock) return;
    const id = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(id);
  }, [isMock]);
  return useMemo(() => {
    if (isMock) {
      mock ??= { run: mockRun(Date.now()), b: createFleetBuilder(), n: 0 };
      mock.b.add(mock.run.events, mock.b.read, countUntil(mock.run, Date.now()));
      const f = mock.b.snapshot({ width: mock.run.width, endsAt: mock.run.endsAt });
      return f ? (f.mock ? f : Object.assign(f, { mock: true })) : null;
    }
    const opts = { width: swarm?.run?.width ?? null, endsAt: swarm?.run?.endsAt ?? null };
    // core's shape: /swarm's GPU agent rows carry each lane's goal and tool calls (polled while the run goes)
    const rows = swarm?.agents.filter((a) => a.slot != null && a.steps !== undefined) ?? [];
    if (rows.length) return fleetFromEvents(eventsFromSwarm(rows), opts);
    // lane fields on the stream's events, else core's stream lines ("Lane 12: search_web …")
    const direct = fromStream(evs).snapshot(opts);
    if (direct) return direct;
    return fleetFromEvents(eventsFromLaneLines(evs), opts);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMock, tick, evs, swarm?.agents, swarm?.run?.width, swarm?.run?.endsAt]);
}

export const fleetLive = (f: Fleet | null, now = Date.now()) => !!f && (f.totals.active > 0 || (f.endsAt != null && f.endsAt > now));

const fmtK = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${Math.round(v / 1e3)}k` : v.toLocaleString('en-CA'));
export const fmtLeft = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const fmtMs = (ms: number | null) => (ms == null ? '' : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);

const TOOL_ICON: Record<Tool | 'done' | 'failed' | 'recalled' | 'idle', string> = { search: '⌕', fetch: '↓', read: '▤', save: '✦', verify: '✓', think: '…', other: '·', done: '■', failed: '×', recalled: '◷', idle: '' };

/** The live meters across the fleet. */
export function FleetMeters({ fleet, now }: { fleet: Fleet; now: number }) {
  const t = fleet.totals;
  const cells: [string, React.ReactNode][] = [
    ['agents active', <><Counter value={t.active} /><small>/{fleet.width}</small></>],
    ['searches', <Counter value={t.searches} />],
    ['pages fetched', <Counter value={t.fetches} />],
    ['tokens in / out', <>{fmtK(t.tokensIn || t.tokens)}<small>/{fmtK(t.tokensOut)}</small></>],
    ['findings', <Counter value={t.findings} />],
    ['verified ties', <Counter value={t.verified} />],
    ['new people', <Counter value={t.newPeople} />],
    ['leads handed on', <Counter value={t.handoffs} />],
  ];
  if (fleet.endsAt != null) cells.push(['left', fmtLeft(fleet.endsAt - now)]);
  return (
    <div className="sw-totals flt-meters">
      {cells.map(([k, v]) => <div key={k} className="swt"><b className="tnum">{v}</b><span>{k}</span></div>)}
    </div>
  );
}

type TileProps = { a: FleetAgent; sig: string; i: number; on: boolean; fresh: boolean; onHover: (s: number | null) => void; onPick: (s: number) => void; reg: (s: number, el: HTMLElement | null) => void };
/** what a tile shows, so a rebuilt snapshot re-renders only the tiles that changed */
const tileSig = (a: FleetAgent) => `${a.state}|${a.cur?.goal ?? ''}|${a.last ? `${a.last.seq}:${a.last.status}:${a.last.callId ?? ''}` : ''}|${a.steps}|${a.findings}|${a.verified}|${a.gpu}`;
const Tile = memo(function Tile({ a, i, on, fresh, onHover, onPick, reg }: TileProps) {
  const step = a.last;
  const live = a.state !== 'idle' && a.state !== 'done' && a.state !== 'failed' && a.state !== 'recalled';
  // fewer words, not smaller ones: the icon says the tool, the line the domain or query
  const line = a.state === 'idle' ? 'waiting'
    : a.state === 'recalled' ? (a.findings ? `${a.findings} found` : '')
    : a.state === 'done' ? `${a.findings} found`
    : a.state === 'failed' ? 'failed' : step ? stepShort(step) : 'starting';
  const full = step && live ? stepText(step) : a.state === 'recalled' ? 'recalled from memory' : line;
  return (
    <li
      ref={(el) => reg(a.slot, el)}
      className={`flt-t t-${a.state} ${on ? 'on' : ''} ${live ? 'live' : ''}`}
      style={{ ['--i' as string]: i }}
      onMouseEnter={() => onHover(a.slot)}
      onClick={() => onPick(a.slot)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(a.slot); } }}
      aria-label={`Agent ${a.slot}: ${a.cur?.goal ?? 'idle'}, ${full}`}
      title={`Agent ${a.slot} · ${a.cur?.goal ?? 'idle'} · ${full}`}
    >
      <span className="flt-l1"><b>{a.cur ? shortGoal(a.cur.goal) : `Agent ${a.slot}`}</b><i className="tnum">{a.slot}</i></span>
      <span className="flt-l2"><i aria-hidden>{TOOL_ICON[a.state]}</i>{a.state === 'recalled' && <em className="sw-mem">memory</em>}<span>{line}</span>{a.steps > 0 && <em className="flt-c tnum" title="tool steps">{a.steps}</em>}</span>
      {fresh && <i className="flt-pulse" key={a.verified} aria-hidden>✓</i>}
    </li>
  );
}, (p, n) => p.sig === n.sig && p.on === n.on && p.fresh === n.fresh && p.i === n.i && p.onHover === n.onHover && p.onPick === n.onPick);

const LIVE = new Set(['search', 'fetch', 'read', 'save', 'verify', 'think', 'other']);
const still = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * One canvas over the board for everything that moves: the sweep along each working tile, the fill pulse on a
 * tile that is saving, and the arcs for leads handed between lanes. One loop at about 30 fps instead of a CSS
 * animation per tile (a hundred of those cost the page a third of its frame rate).
 */
function BoardLayer({ fleet, tiles, box }: { fleet: Fleet; tiles: React.RefObject<Map<number, HTMLElement>>; box: React.RefObject<HTMLDivElement | null> }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const latest = useRef(fleet);
  latest.current = fleet;
  // the fleet's clock: the newest event time, so a replayed or mocked run animates on its own time
  const sync = useRef({ wall: performance.now(), at: fleet.lastAt });
  useEffect(() => { sync.current = { wall: performance.now(), at: fleet.lastAt }; }, [fleet.lastAt]);
  useEffect(() => {
    const c = cv.current, b = box.current;
    if (!c || !b || still()) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    let raf = 0, last = 0;
    // tiles do not move while the board keeps its size: measure each once per size
    const at = new Map<number, [number, number, number, number]>();
    let size = '';
    let r = b.getBoundingClientRect();
    const rect = (slot: number) => {
      let p = at.get(slot);
      if (!p) {
        const el = tiles.current?.get(slot);
        if (!el) return null;
        const e = el.getBoundingClientRect();
        p = [e.left - r.left, e.top - r.top, e.width, e.height];
        at.set(slot, p);
      }
      return p;
    };
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      if (t - last < 32) return;
      last = t;
      const w = b.clientWidth, hgt = b.clientHeight;
      if (`${w}x${hgt}` !== size) { size = `${w}x${hgt}`; r = b.getBoundingClientRect(); at.clear(); }
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, r.width, r.height);
      const wall = performance.now();
      // working tiles: a short orange bar sweeping along the bottom edge; saving tiles: a soft orange fill that pulses
      ctx.fillStyle = '#d4552a';
      const saving: [number, number, number, number, number][] = [];
      for (const a of latest.current.agents) {
        if (!LIVE.has(a.state)) continue;
        const q = rect(a.slot);
        if (!q) continue;
        const [x, y, tw, th] = q;
        if (a.state === 'save') saving.push([x, y, tw, th, a.slot]);
        const ph = ((wall / 1600) + a.slot * 0.037) % 1;
        const bw = tw * 0.42;
        const x0 = Math.max(x + 3, x + (ph * 1.42 - 0.42) * tw), x1 = Math.min(x + tw - 3, x + (ph * 1.42 - 0.42) * tw + bw);
        if (x1 > x0) ctx.fillRect(x0, y + th - 2.5, x1 - x0, 2);
      }
      for (const [x, y, tw, th, slot] of saving) {
        ctx.fillStyle = `rgba(212, 85, 42, ${0.07 + 0.07 * (1 + Math.sin(wall / 140 + slot))})`;
        ctx.fillRect(x + 1, y + 1, tw - 2, th - 2);
      }
      const now = sync.current.at + (wall - sync.current.wall);
      for (const h of latest.current.handoffs) {
        const age = (now - h.at) / 2600;
        if (age < 0 || age > 1) continue;
        const pa = rect(h.from), pb = rect(h.to);
        if (!pa || !pb) continue;
        const ax = pa[0] + pa[2] / 2, ay = pa[1] + pa[3] / 2, bx = pb[0] + pb[2] / 2, by = pb[1] + pb[3] / 2;
        const mx = (ax + bx) / 2, my = Math.min(ay, by) - 30 - Math.abs(ax - bx) * 0.12;
        const fade = 1 - Math.max(0, age - 0.6) / 0.4;
        ctx.strokeStyle = `rgba(212, 85, 42, ${0.5 * fade})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo(mx, my, bx, by); ctx.stroke();
        const k = Math.min(1, age / 0.6), u = 1 - k;
        const px = u * u * ax + 2 * u * k * mx + k * k * bx, py = u * u * ay + 2 * u * k * my + k * k * by;
        // on white: a soft orange halo, then a darker orange core so the spark reads
        ctx.fillStyle = `rgba(212, 85, 42, ${0.18 * fade})`;
        ctx.beginPath(); ctx.arc(px, py, 8, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = `rgba(150, 52, 18, ${fade})`;
        ctx.beginPath(); ctx.arc(px, py, 3.2, 0, Math.PI * 2); ctx.fill();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [box, tiles]);
  return <canvas ref={cv} className="flt-arcs" aria-hidden />;
}

function Trace({ a, pinned, left, onClose }: { a: FleetAgent; pinned: boolean; left: boolean; onClose: () => void }) {
  const steps = a.tasks.slice(-4).reverse();
  return (
    <aside className={`flt-trace ${pinned ? 'pinned' : ''} ${left ? 'left' : ''}`} aria-label={`Agent ${a.slot} trace`}>
      <header>
        <b>Agent {a.slot}</b>
        <span>{a.steps} steps · {a.findings} findings{a.verified ? ` · ${a.verified} verified` : ''}</span>
        {pinned && <button type="button" className="sws-x" onClick={onClose} aria-label="Close the trace"><svg width="10" height="10" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></button>}
      </header>
      <div className="flt-tr-body">
        {steps.length === 0 && <p className="flt-tr-empty">Waiting for a lead from the frontier.</p>}
        {steps.map((t, k) => (
          <section key={k} className="flt-task">
            <div className="flt-goal">
              {t.recalled && <em className="sw-mem">memory</em>}
              <b>{t.goal}</b>
              {t.role && <small>{t.role}</small>}
              {t.fromSlot != null && <small className="flt-from">lead from agent {t.fromSlot}</small>}
            </div>
            <ol>
              {t.steps.map((s, j) => <TraceStep key={j} s={s} recalled={t.recalled} t0={t.startedAt} />)}
            </ol>
          </section>
        ))}
      </div>
    </aside>
  );
}

function TraceStep({ s, recalled, t0 }: { s: FleetStep; recalled: boolean; t0: number }) {
  const target = s.query ? `“${s.query}”` : s.url ? s.url.replace(/^https?:\/\/(www\.)?/, '') : '';
  return (
    <li className={`flt-st k-${s.tool} ${s.status}`}>
      <span className="flt-st-h">
        <i>{TOOL_ICON[s.tool]}</i>
        <b>{s.toolName || s.tool}</b>
        {target && (s.url && !s.query ? <a href={s.url} target="_blank" rel="noreferrer">{target}</a> : <span>{target}</span>)}
        <small className="tnum">{recalled ? '' : s.status === 'running' ? 'running' : `+${((s.at - t0) / 1000).toFixed(1)} s${s.ms != null ? ` · ${fmtMs(s.ms)}` : ''}`}</small>
      </span>
      {s.finding && (
        <span className={`flt-fd ${s.finding.verified ? 'v' : ''}`}>
          <b>{s.finding.claim}</b>
          {s.finding.quote && <q>{s.finding.quote.replace(/^[“"]|[”"]$/g, '')}</q>}
          {s.finding.source && <a href={s.finding.source} target="_blank" rel="noreferrer">{s.finding.host ?? 'source'}</a>}
          {s.finding.verified && <small>verified</small>}
        </span>
      )}
    </li>
  );
}

/** The newest tool calls and findings across every lane. */
function Ticker({ fleet }: { fleet: Fleet }) {
  // a busy run makes dozens of calls a second: the list turns over at a pace that can be read
  const latest = useRef(fleet);
  latest.current = fleet;
  const [shown, setShown] = useState(fleet);
  useEffect(() => { const id = setInterval(() => setShown(latest.current), 1200); return () => clearInterval(id); }, []);
  fleet = shown;
  return (
    <ol className="flt-ticker" aria-label="Latest tool calls and findings">
      {fleet.ticker.slice(0, 14).map((x) => (
        <li key={x.key} className={`k-${x.tool} ${x.finding ? 'f' : ''}`}>
          <i className="tnum">{x.slot}</i>
          <span className="flt-tk-i">{TOOL_ICON[x.tool]}</span>
          {x.recalled && <em className="sw-mem">memory</em>}
          <span className="flt-tk-t">{x.finding ? x.finding.claim : x.text}</span>
          {x.url && <a href={x.url} target="_blank" rel="noreferrer">{x.finding?.host ?? x.url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]}</a>}
        </li>
      ))}
    </ol>
  );
}

/** The fleet body of the stage: one bank of tiles per GPU, the trace beside on hover or click, the ticker below. */
export function FleetBoard({ fleet }: { fleet: Fleet }) {
  const [hover, setHover] = useState<number | null>(null);
  const [pin, setPin] = useState<number | null>(null);
  const tiles = useRef(new Map<number, HTMLElement>());
  const box = useRef<HTMLDivElement>(null);
  const reg = useMemo(() => (s: number, el: HTMLElement | null) => { if (el) tiles.current.set(s, el); else tiles.current.delete(s); }, []);
  const banks = useMemo(() => {
    const out: FleetAgent[][] = [];
    for (const a of fleet.agents) (out[a.gpu] ??= []).push(a);
    return out.filter(Boolean);
  }, [fleet.agents]);
  const most = Math.max(...banks.map((b) => b.length));
  const cols = most > 32 ? 8 : most > 12 ? 6 : 4;
  const rows = Math.ceil(most / cols);
  const pick = useCallback((s: number) => setPin((p) => (p === s ? null : s)), []);
  const shown = pin ?? hover;
  const sel = shown != null ? fleet.agents[shown - 1] : null;
  useEffect(() => {
    if (pin == null) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setPin(null); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [pin]);
  // tiles enter with the swarm reveal animation (CSS, once per mount)
  return (
    <div className="flt" style={{ ['--cols' as string]: cols, ['--rows' as string]: rows }}>
      <div className="flt-banks" ref={box} onMouseLeave={() => setHover(null)}>
        {banks.map((b, g) => {
          const act = b.filter((a) => a.state !== 'idle' && a.state !== 'done' && a.state !== 'failed' && a.state !== 'recalled').length;
          return (
            <section key={g} className="flt-bank">
              <div className="flt-bank-hd"><b>Slots {b[0]?.slot ?? g * fleet.perGpu + 1}–{b[b.length - 1]?.slot ?? (g + 1) * fleet.perGpu}</b><span className="tnum">{act} of {b.length} working</span>{g === 0 ? <span className="flt-key"><i className="k-search">⌕</i>search <i className="k-fetch">↓</i>fetch <i className="k-read">▤</i>read <i className="k-save">✦</i>save <i className="k-verify">✓</i>verify <i>◷</i>recalled</span> : null}</div>
              <ol className="flt-grid">
                {b.map((a, i) => <Tile key={a.slot} a={a} sig={tileSig(a)} i={i + g * 8} on={shown === a.slot} fresh={a.lastVerifiedAt != null && fleet.lastAt - a.lastVerifiedAt < 1400} onHover={setHover} onPick={pick} reg={reg} />)}
              </ol>
            </section>
          );
        })}
        <BoardLayer fleet={fleet} tiles={tiles} box={box} />
        {sel && <Trace a={sel} pinned={pin != null} left={((sel.slot - 1) % fleet.perGpu) % cols >= cols / 2} onClose={() => setPin(null)} />}
      </div>
      <Ticker fleet={fleet} />
    </div>
  );
}
