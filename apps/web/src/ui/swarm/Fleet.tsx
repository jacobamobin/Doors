'use client';
/**
 * The live fleet on the swarm stage: every lane at once as its own tile, banked per GPU, each tile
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
import { createFleetBuilder, stepShort, stepText, type Fleet, type FleetBuilder, type FleetAgent, type FleetStep, type Tool } from './fleet-data';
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
    return fromStream(evs).snapshot({ width: swarm?.run?.width ?? null, endsAt: swarm?.run?.endsAt ?? null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMock, tick, evs, swarm?.run?.width, swarm?.run?.endsAt]);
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

const Tile = memo(function Tile({ a, i, on, fresh, onHover, onPick, reg }: { a: FleetAgent; v: number; i: number; on: boolean; fresh: boolean; onHover: (s: number | null) => void; onPick: (s: number) => void; reg: (s: number, el: HTMLElement | null) => void }) {
  const step = a.last;
  const live = a.state !== 'idle' && a.state !== 'done' && a.state !== 'failed' && a.state !== 'recalled';
  const line = a.state === 'idle' ? 'waiting for a lead'
    : a.state === 'recalled' ? `recalled${a.findings ? ` · ${a.findings} finding${a.findings === 1 ? '' : 's'}` : ''}`
    : a.state === 'done' ? `done · ${a.findings} finding${a.findings === 1 ? '' : 's'}`
    : a.state === 'failed' ? 'failed' : step ? stepShort(step) : 'starting';
  const full = step && live ? stepText(step) : line;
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
      title={`${a.cur?.goal ?? 'idle'} · ${full}`}
    >
      <i className="flt-n tnum">{a.slot}</i>
      <span className="flt-l1"><b>{a.cur?.goal ?? '—'}</b></span>
      <span className="flt-l2"><i>{TOOL_ICON[a.state]}</i>{a.state === 'recalled' && <em className="sw-mem">memory</em>}<span>{line}</span>{a.steps > 0 && <em className="flt-c tnum" title="tool steps">{a.steps}</em>}</span>
      {fresh && <i className="flt-pulse" key={a.verified} />}
    </li>
  );
});

/** Arcs for leads handed between lanes, drawn only while one is in flight. */
function HandoffLayer({ fleet, tiles, box }: { fleet: Fleet; tiles: React.RefObject<Map<number, HTMLElement>>; box: React.RefObject<HTMLDivElement | null> }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const latest = useRef(fleet);
  latest.current = fleet;
  // the fleet's clock: the newest event time, so a replayed or mocked run animates on its own time
  const sync = useRef({ wall: performance.now(), at: fleet.lastAt });
  useEffect(() => { sync.current = { wall: performance.now(), at: fleet.lastAt }; }, [fleet.lastAt]);
  const recent = fleet.handoffs.filter((h) => fleet.lastAt - h.at < 2600).length;
  useEffect(() => {
    const c = cv.current, b = box.current;
    if (!c || !b || !recent) { if (c) c.getContext('2d')?.clearRect(0, 0, c.width, c.height); return; }
    const ctx = c.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    // tiles do not move while the board keeps its size: measure each centre once per size
    const at = new Map<number, [number, number]>();
    let size = '';
    let r = b.getBoundingClientRect();
    const centre = (slot: number) => {
      let p = at.get(slot);
      if (!p) {
        const el = tiles.current?.get(slot);
        if (!el) return null;
        const e = el.getBoundingClientRect();
        p = [e.left + e.width / 2 - r.left, e.top + e.height / 2 - r.top];
        at.set(slot, p);
      }
      return p;
    };
    const draw = () => {
      const w = b.clientWidth, hgt = b.clientHeight;
      if (`${w}x${hgt}` !== size) { size = `${w}x${hgt}`; r = b.getBoundingClientRect(); at.clear(); }
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, r.width, r.height);
      const now = sync.current.at + (performance.now() - sync.current.wall);
      let any = false;
      for (const h of latest.current.handoffs) {
        const age = (now - h.at) / 2600;
        if (age < 0 || age > 1) continue;
        const pa = centre(h.from), pb = centre(h.to);
        if (!pa || !pb) continue;
        any = true;
        const [ax, ay] = pa, [bx, by] = pb;
        const mx = (ax + bx) / 2, my = Math.min(ay, by) - 30 - Math.abs(ax - bx) * 0.12;
        const fade = 1 - Math.max(0, age - 0.6) / 0.4;
        ctx.strokeStyle = `rgba(255, 196, 120, ${0.45 * fade})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo(mx, my, bx, by); ctx.stroke();
        const k = Math.min(1, age / 0.6), u = 1 - k;
        const px = u * u * ax + 2 * u * k * mx + k * k * bx, py = u * u * ay + 2 * u * k * my + k * k * by;
        ctx.fillStyle = `rgba(255, 226, 170, ${fade})`;
        ctx.beginPath(); ctx.arc(px, py, 3.2, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = `rgba(255, 196, 120, ${0.25 * fade})`;
        ctx.beginPath(); ctx.arc(px, py, 8, 0, Math.PI * 2); ctx.fill();
      }
      if (any) raf = requestAnimationFrame(draw); else ctx.clearRect(0, 0, r.width, r.height);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [recent, box, tiles]);
  return <canvas ref={cv} className="flt-arcs" aria-hidden />;
}

function Trace({ a, pinned, left, onClose }: { a: FleetAgent; pinned: boolean; left: boolean; onClose: () => void }) {
  const steps = a.tasks.slice(-4).reverse();
  return (
    <aside className={`flt-trace ${pinned ? 'pinned' : ''} ${left ? 'left' : ''}`} aria-label={`Agent ${a.slot} trace`}>
      <header>
        <b>Agent {a.slot}</b>
        <span>GPU {a.gpu + 1} · {a.steps} steps · {a.findings} findings{a.verified ? ` · ${a.verified} verified` : ''}</span>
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
              <div className="flt-bank-hd"><b>GPU {g + 1}</b><span className="tnum">{act} of {b.length} working</span>{g === 0 ? <span className="flt-key"><i className="k-search">⌕</i>search <i className="k-fetch">↓</i>fetch <i className="k-read">▤</i>read <i className="k-save">✦</i>save <i className="k-verify">✓</i>verify <i>◷</i>recalled</span> : null}<span className="flt-tel">TELUS</span></div>
              <ol className="flt-grid">
                {b.map((a, i) => <Tile key={a.slot} a={a} v={a.v} i={i + g * 8} on={shown === a.slot} fresh={a.lastVerifiedAt != null && fleet.lastAt - a.lastVerifiedAt < 1400} onHover={setHover} onPick={pick} reg={reg} />)}
              </ol>
            </section>
          );
        })}
        <HandoffLayer fleet={fleet} tiles={tiles} box={box} />
        {sel && <Trace a={sel} pinned={pin != null} left={((sel.slot - 1) % fleet.perGpu) % cols >= cols / 2} onClose={() => setPin(null)} />}
      </div>
      <Ticker fleet={fleet} />
    </div>
  );
}
