'use client';
/**
 * "How it works": a short onboarding sequence of four slides shown once per session, right after the pick and
 * before the launch sequence. The pick itself is already sent when these appear (store.pick), so the session's
 * agents are at work the whole time. Each slide is clicked through (button, Enter, →; ← goes back; swipe
 * on touch); Space holds the slide's animation and continues it (presenter controls); the last button hands over to the launch sequence (store.finishOnboarding).
 *
 * Every statement here is a fixed fact about the setup. The only live numbers are on the last slide, read from
 * this session's own GET /api/sessions/:id/swarm (run.width, run.slotsInUse, run.tokensThisRun) while that slide
 * is open; a missing value is not shown.
 */
import './how-it-works.css';
import { presenterKey, setHeld } from '@/state/presenter';
import { PresenterHint } from './PresenterHint';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { isFixture } from '@/state/api';
import { DoorMark } from './Companion';
import { canada } from './canadaShape';

const LEAVE_MS = 420;

const SLIDES = [
  { title: 'Private by design', line: 'Public pages only, every fact with its source, and anyone can remove themselves.' },
  { title: 'Two H200s in Canada', line: '128 agents at once, 64 per GPU, on an open model hosted in Canada.' },
  { title: 'A swarm, not a chatbot', line: 'Agents share one frontier, and a verifier checks every quote against its page.' },
  { title: "Fast because it's parallel", line: 'About 29,000 tokens per second with 64 agents in parallel.' },
] as const;

const fmt = (v: number) => Math.round(v).toLocaleString('en-CA');

export function HowItWorks() {
  const on = useRooms((s) => s.onboarding);
  const sessionId = useRooms((s) => s.sessionId);
  const [shown, setShown] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [at, setAt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!on) {
      // onboarding ended some other way (finished elsewhere, a fresh start, a resume): close, with the same fade
      setLeaving(true);
      const id = setTimeout(() => setShown(false), LEAVE_MS);
      return () => clearTimeout(id);
    }
    setShown(true);
    setLeaving(false);
    setAt(0);
  }, [on]);
  useEffect(() => { if (shown) root.current?.focus({ preventScroll: true }); }, [shown]);

  const finish = useCallback(() => {
    setHeld(false);
    setLeaving(true);
    useRooms.getState().finishOnboarding();
    setTimeout(() => setShown(false), LEAVE_MS);
  }, []);
  const next = useCallback(() => { if (at >= SLIDES.length - 1) finish(); else setAt(at + 1); }, [at, finish]);
  const back = useCallback(() => setAt((v) => Math.max(0, v - 1)), []);

  useEffect(() => {
    if (!shown || leaving) return;
    const k = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // a focused button already answers Enter and Space with its own click
      const onButton = e.target instanceof HTMLButtonElement && root.current?.contains(e.target);
      // Space moves on, like the right arrow: the slides never advance by themselves
      if (e.key === ' ' && !onButton && presenterKey(e)) { e.preventDefault(); e.stopPropagation(); setHeld(false); next(); return; }
      if (e.key === 'ArrowRight' || (e.key === 'Enter' && !onButton)) { e.preventDefault(); e.stopPropagation(); setHeld(false); next(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); setHeld(false); back(); }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [shown, leaving, next, back]);

  if (!shown) return null;
  const last = at === SLIDES.length - 1;
  return (
    <div
      ref={root}
      className={`hw ${leaving ? 'out' : ''}`}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-roledescription="carousel"
      aria-label="How Doors works"
      onTouchStart={(e) => { const t = e.touches[0]; touch.current = { x: t.clientX, y: t.clientY }; }}
      onTouchEnd={(e) => {
        const s = touch.current; touch.current = null;
        const t = e.changedTouches[0];
        if (!s || !t) return;
        const dx = t.clientX - s.x, dy = t.clientY - s.y;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.3) { if (dx < 0) next(); else back(); }
      }}
    >
      <header className="hw-top">
        <div className="ld-brand"><DoorMark size={18} />Doors</div>
        <span className="hw-count tnum">{at + 1} / {SLIDES.length}</span>
      </header>
      <div className="hw-stage">
        {SLIDES.map((s, i) => (
          <section
            key={s.title}
            className={`hw-slide ${i === at ? 'on' : i < at ? 'past' : 'next'}`}
            aria-hidden={i !== at}
            aria-roledescription="slide"
            aria-label={`${i + 1} of ${SLIDES.length}`}
          >
            <div className="hw-text">
              <h1>{s.title}</h1>
              <p>{s.line}</p>
            </div>
            <div className="hw-fig">
              {i === 0 ? <PrivateFig /> : i === 1 ? <GpuFig /> : i === 2 ? <SwarmFig /> : <SpeedFig active={i === at && !leaving} sessionId={sessionId} />}
            </div>
          </section>
        ))}
      </div>
      <footer className="hw-foot">
        <div className="hw-dots" aria-hidden>
          {SLIDES.map((s, i) => <i key={s.title} className={i === at ? 'on' : i < at ? 'done' : ''} />)}
        </div>
        <div className="hw-acts">
          <button type="button" className={`hw-back ${at === 0 ? 'hide' : ''}`} onClick={back} tabIndex={at === 0 ? -1 : 0} aria-label="Previous slide">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          <button type="button" className="hw-go" onClick={next} disabled={leaving}>
            {last ? 'Watch them work' : 'Next'}
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden><path d="M3 8h10M9 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>
      </footer>
      <PresenterHint />
    </div>
  );
}

/* ---------- 1. Private by design ---------- */

// the map on its own centred stage: desktop puts the fact card to its right, phones put it below
const WIDE = { w: 780, h: 470, map: { x: 16, y: 10, w: 450, h: 392 }, card: { x: 548, y: 0 } };
const TALL = { w: 450, h: 640, map: { x: 24, y: 8, w: 402, h: 372 }, card: { x: 125, y: 466 } };
const MAPS = { wide: canada(WIDE.map.w, WIDE.map.h, 4), tall: canada(TALL.map.w, TALL.map.h, 4) };
/** Toronto: where the GPUs' work lands in this picture */
const NODE_AT: [number, number] = [-79.4, 43.7];
/** pages arrive from across the country */
const FROM: [number, number][] = [[-123.1, 49.3], [-114.1, 51.0], [-97.1, 49.9], [-73.6, 45.5], [-63.6, 44.6], [-68.5, 63.7], [-114.4, 62.5]];

/** a phone in portrait: the fact card goes under the map instead of beside it */
function useNarrow() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const m = window.matchMedia('(max-width: 640px)');
    const on = () => setNarrow(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

function PrivateFig() {
  const narrow = useNarrow();
  const L = narrow ? TALL : WIDE;
  const M = narrow ? MAPS.tall : MAPS.wide;
  const [mx, my] = M.at(...NODE_AT);
  const nx = L.map.x + mx, ny = L.map.y + my;
  const card = narrow ? L.card : { x: L.card.x, y: Math.max(20, Math.min(L.h - 142, ny - 120)) };
  const link = narrow
    ? `M${nx} ${ny + 46} C ${nx} ${ny + 90}, ${card.x + 100} ${card.y - 50}, ${card.x + 100} ${card.y}`
    : `M${nx + 22} ${ny} C ${nx + 90} ${ny}, ${card.x - 60} ${card.y + 61}, ${card.x} ${card.y + 61}`;
  return (
    <svg className="hw-svg hw-priv" viewBox={`0 0 ${L.w} ${L.h}`} role="img" aria-label="Public pages flow into an open model on Canadian GPUs; each fact carries its source">
      <path className="hw-ca" pathLength={1} d={M.d} transform={`translate(${L.map.x} ${L.map.y})`} />
      {FROM.map(([lng, lat], i) => {
        const [px, py] = M.at(lng, lat);
        const x = L.map.x + px, y = L.map.y + py;
        return (
          <g key={i} className="hw-page" style={{ ['--dx' as string]: `${x - nx}px`, ['--dy' as string]: `${y - ny}px`, ['--d' as string]: `${i * 0.55}s` }} transform={`translate(${nx} ${ny})`}>
            <g className="hw-page-in">
              <rect x="-10" y="-12.5" width="20" height="25" rx="3.5" />
              <path d="M-5.5 -6h11M-5.5 -1h11M-5.5 4h7" />
            </g>
          </g>
        );
      })}
      <circle cx={nx} cy={ny} r="18" className="hw-node" />
      <g transform={`translate(${nx} ${ny})`} className="hw-lock">
        <path d="M-4.5 -1.5v-3a4.5 4.5 0 0 1 9 0v3" />
        <rect x="-6.5" y="-1.5" width="13" height="9" rx="2" />
      </g>
      <g className="hw-pill" transform={`translate(${nx} ${ny + 34})`}>
        <rect x="-86" y="-1" width="172" height="26" rx="13" />
        <text y="16.5" textAnchor="middle" className="hw-cap">Open model · Canadian GPUs</text>
      </g>
      <path className="hw-link" d={link} />
      {/* a fact, with its source */}
      <g className="hw-fact" transform={`translate(${card.x} ${card.y})`}>
        <rect width="200" height="122" rx="16" className="hw-card" />
        <circle cx="30" cy="32" r="12" className="hw-av" />
        <rect x="52" y="24" width="112" height="8" rx="4" className="hw-sk" />
        <rect x="52" y="38" width="76" height="6" rx="3" className="hw-sk hw-sk-lt" />
        <rect x="18" y="60" width="160" height="6" rx="3" className="hw-sk hw-sk-lt" />
        <g transform="translate(18 82)">
          <rect width="84" height="26" rx="13" className="hw-chip" />
          <path d="M14 13h6m-3-3 3 3-3 3" className="hw-chip-ic" />
          <text x="27" y="17.5" className="hw-chip-t">source</text>
        </g>
        <g transform="translate(108 82)">
          <rect width="76" height="26" rx="13" className="hw-chip ghost" />
          <path d="M12 9l8 8M20 9l-8 8" className="hw-chip-x" />
          <text x="25" y="17.5" className="hw-chip-g">remove</text>
        </g>
      </g>
    </svg>
  );
}

/* ---------- 2. Two H200s in Canada ---------- */

// a fixed scatter of start times so the bank looks busy without any number standing for real activity
const CELL_DELAY = Array.from({ length: 64 }, (_, i) => ((i * 37) % 64) / 64);

function GpuFig() {
  return (
    <div className="hw-gpus" role="img" aria-label="Two NVIDIA H200 GPUs, 64 agents each">
      <div className="hw-gpu-row">
        {[0, 1].map((g) => (
          <div key={g} className="hw-gpu">
            <div className="hw-gpu-hd">
              <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden><rect x="4" y="4" width="12" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" /><rect x="7.5" y="7.5" width="5" height="5" rx="1" fill="var(--accent)" /><path d="M7 1.5v2.5M10 1.5v2.5M13 1.5v2.5M7 16v2.5M10 16v2.5M13 16v2.5M1.5 7h2.5M1.5 10h2.5M1.5 13h2.5M16 7h2.5M16 10h2.5M16 13h2.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
              <b>NVIDIA H200</b>
              <span className="tnum">64 agents</span>
            </div>
            <ol className="hw-cells">
              {CELL_DELAY.map((d, i) => <li key={i} style={{ ['--d' as string]: `${(d * 3.2 + g * 0.4).toFixed(2)}s`, ['--w' as string]: `${(0.5 + Math.floor(i / 8) * 0.22 + (i % 8) * 0.04 + g * 0.35).toFixed(2)}s` }} />)}
            </ol>
          </div>
        ))}
      </div>
      <div className="hw-chips">
        <span><b className="tnum">128</b> agents at once</span>
        <span><b className="tnum">260k-token</b> context per request</span>
        <span>Hosted in Canada</span>
      </div>
    </div>
  );
}

/* ---------- 3. A swarm, not a chatbot ---------- */

const TOOLS = [
  { x: 70, y: 54, t: 'Search the web', s: null },
  { x: 250, y: 54, t: 'Fetch a page', s: 'direct, then Firecrawl' },
  { x: 70, y: 206, t: 'Read stored', s: null },
  { x: 250, y: 206, t: 'Save a finding', s: null },
] as const;

function ToolIcon({ i }: { i: number }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (i === 0) return <g {...p}><circle cx="-1" cy="-1" r="5" /><path d="M3 3l4 4" /></g>;
  if (i === 1) return <g {...p}><path d="M-6 -4h8l4 4v6h-12z" /><path d="M0 -1v6m-2.5-2.5L0 5l2.5-2.5" /></g>;
  if (i === 2) return <g {...p}><ellipse cx="0" cy="-4" rx="6" ry="2.5" /><path d="M-6 -4v8c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-8" /></g>;
  return <g {...p}><path d="M-5 -6h10v13l-5-3.5-5 3.5z" /></g>;
}

function SwarmFig() {
  return (
    <div className="hw-swarm">
      <figure className="hw-panel">
        <svg className="hw-svg" viewBox="0 0 320 260" role="img" aria-label="One agent with four tools: search the web, fetch a page, read stored, save a finding">
          {TOOLS.map((tl, i) => (
            <path key={`s${i}`} className="hw-spoke" style={{ ['--d' as string]: `${i * 0.7}s`, ['--i' as string]: i }} d={`M160 130 L${tl.x} ${tl.y}`} />
          ))}
          {TOOLS.map((tl, i) => (
            <g key={tl.t} className="hw-tool" style={{ ['--d' as string]: `${i * 0.7}s`, ['--i' as string]: i }} transform={`translate(${tl.x} ${tl.y})`}>
              <rect x="-68" y={tl.s ? -24 : -18} width="136" height={tl.s ? 48 : 36} rx="12" />
              <g transform={`translate(-50 ${tl.s ? -7 : 0})`} className="hw-tool-ic"><ToolIcon i={i} /></g>
              <text x="-38" y={tl.s ? -3 : 4.5} className="hw-tool-t">{tl.t}</text>
              {tl.s && <text x="-58" y="15" className="hw-tool-s">{tl.s}</text>}
            </g>
          ))}
          <circle cx="160" cy="130" r="40" className="hw-hub-ring" />
          <circle cx="160" cy="130" r="30" className="hw-hub" />
          <text x="160" y="127" textAnchor="middle" className="hw-hub-t">Agent</text>
          <text x="160" y="142" textAnchor="middle" className="hw-hub-s">Qwen</text>
        </svg>
        <figcaption>Each agent: small open model <code>qwen4-35b-a3b</code></figcaption>
      </figure>
      <figure className="hw-panel">
        <svg className="hw-svg" viewBox="0 0 320 260" role="img" aria-label="Many agents feed one shared frontier; a verifier checks each quote against its page">
          <text x="44" y="30" textAnchor="middle" className="hw-lbl">Agents</text>
          <text x="164" y="30" textAnchor="middle" className="hw-lbl">One frontier</text>
          <text x="276" y="30" textAnchor="middle" className="hw-lbl">Verifier</text>
          {Array.from({ length: 12 }, (_, i) => {
            const cx = 26 + (i % 3) * 18, cy = 64 + Math.floor(i / 3) * 40;
            return (
              <g key={i} className="hw-agent" style={{ ['--i' as string]: i }}>
                <path className="hw-feed" style={{ ['--d' as string]: `${(i * 0.29) % 2.4}s` }} d={`M${cx + 6} ${cy} C 92 ${cy}, 100 130, 124 130`} />
                <circle cx={cx} cy={cy} r="6" className="hw-ag" style={{ ['--d' as string]: `${(i * 0.29) % 2.4}s` }} />
              </g>
            );
          })}
          <rect x="124" y="50" width="80" height="168" rx="14" className="hw-q" />
          <clipPath id="hw-qclip"><rect x="124" y="50" width="80" height="168" rx="14" /></clipPath>
          <g clipPath="url(#hw-qclip)">
            <g className="hw-q-rows">
              {Array.from({ length: 8 }, (_, i) => <rect key={i} x="136" y={34 + i * 26} width="56" height="16" rx="5" className={`hw-q-row ${i % 3 === 0 ? 'hot' : ''}`} />)}
            </g>
          </g>
          <path className="hw-out" d="M204 134 L 246 134" />
          <g transform="translate(276 134)" className="hw-stamp">
            <circle r="28" className="hw-stamp-ring" />
            <path d="M-11 0l7 7 14-15" className="hw-stamp-ok" />
          </g>
          <text x="276" y="190" textAnchor="middle" className="hw-cap sm">every quote vs.</text>
          <text x="276" y="206" textAnchor="middle" className="hw-cap sm">its page</text>
        </svg>
        <figcaption>Shared, so agents don&apos;t repeat each other</figcaption>
      </figure>
    </div>
  );
}

/* ---------- 4. Fast because it's parallel ---------- */

const MEASURED = [
  { agents: 16, tps: 12151 },
  { agents: 32, tps: 19403 },
  { agents: 64, tps: 29142 },
];
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

interface Live { width: number | null; inUse: number | null; tokens: number | null; tps: number | null }

/** This session's run, read while the slide is open; tokens per second from the change in tokensThisRun between reads. */
function useLiveRun(active: boolean, sessionId: string | null): Live | null {
  const [live, setLive] = useState<Live | null>(null);
  useEffect(() => {
    if (!active || !sessionId || isFixture()) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // the moments tokensThisRun was seen to change (the first value read is not a change)
    let seen: number | null = null;
    const changes: { at: number; tok: number }[] = [];
    const read = async () => {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/swarm`, { cache: 'no-store' });
        if (res.ok) {
          const j = (await res.json()) as { run?: Record<string, unknown> | null };
          const run = j?.run && typeof j.run === 'object' ? j.run : null;
          const now = performance.now();
          const tok = num(run?.tokensThisRun);
          if (tok != null) {
            if (seen != null && tok !== seen) { changes.push({ at: now, tok }); if (changes.length > 6) changes.shift(); }
            seen = tok;
          }
          const a = changes[0], b = changes[changes.length - 1];
          const tps = changes.length >= 2 && b.tok > a.tok && b.at - a.at > 500 ? ((b.tok - a.tok) * 1000) / (b.at - a.at) : null;
          const running = run?.active !== false;
          // the same agent count as the launch screen: the run's own size (all its lanes start; each waits its turn for a model call)
          const size = Math.max(num(run?.maxWidth) ?? 0, num(run?.width) ?? 0) || null;
          const busy = num(run?.slotsInUse) ?? num(run?.inUse);
          if (!stop) setLive({ width: running ? size : null, inUse: running && busy != null ? (size != null ? Math.min(busy, size) : busy) : null, tokens: tok, tps: running ? tps : null });
        }
      } catch { /* the slide shows only what it read */ }
      if (!stop) timer = setTimeout(read, 1500);
    };
    void read();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [active, sessionId]);
  return active ? live : null;
}

function SpeedFig({ active, sessionId }: { active: boolean; sessionId: string | null }) {
  const live = useLiveRun(active, sessionId);
  const top = 30000;
  const cells: [string, number | null | undefined][] = [
    ['agents', live?.width],
    ['working now', live?.inUse],
    ['tokens this run', live?.tokens],
    ['tokens / s', live?.tps],
  ];
  // a zero "working now" or "tokens" is the moment before the run's first call, not a reading worth showing
  const shown = cells.filter(([k, v]) => v != null && ((v as number) > 0 || (k === 'agents' && (v as number) >= 0)));
  const allTime = useAllTimeCalls(active);
  return (
    <div className="hw-speed">
      <div className="hw-chart" role="img" aria-label="Measured: 16 agents 12,151 tokens per second, 32 agents 19,403, 64 agents 29,142">
        <div className="hw-grid" aria-hidden><i /><i /><i /></div>
        {MEASURED.map((m, i) => (
          <div key={m.agents} className="hw-col" style={{ ['--h' as string]: `${(100 * m.tps) / top}%`, ['--d' as string]: `${0.15 + i * 0.18}s` }}>
            <div className="hw-bar"><span className="hw-val tnum">{fmt(m.tps)}</span><i /></div>
            <span className="hw-x"><b className="tnum">{m.agents}</b> agents</span>
          </div>
        ))}
      </div>
      <p className="hw-note">Measured on this setup · tokens per second</p>
      {allTime != null && <p className="hw-all"><b className="tnum">{fmt(allTime)}</b> model calls made by Doors agents so far</p>}
      {shown.length > 0 && (
        <div className="hw-live" aria-live="polite">
          <span className="hw-live-tag">This run</span>
          {shown.map(([k, v]) => <span key={k}><b className="tnum">{fmt(v as number)}</b> {k}</span>)}
        </div>
      )}
    </div>
  );
}

/** core's all-time count of model calls (GET /api/stats/world modelCalls), read once the slide opens; null when it is not sent. */
function useAllTimeCalls(active: boolean): number | null {
  const [v, setV] = useState<number | null>(null);
  useEffect(() => {
    if (!active || v != null) return;
    let stop = false;
    fetch('/api/stats/world').then((r) => (r.ok ? r.json() : null)).then((j) => { if (!stop && j && typeof j.modelCalls === 'number' && Number.isFinite(j.modelCalls)) setV(j.modelCalls); }).catch(() => {});
    return () => { stop = true; };
  }, [active, v]);
  return v;
}
