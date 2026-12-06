'use client';
/**
 * The agent swarm: every real agent is a bead that flies out from your door to the source it reads,
 * beads cluster by source, and what an agent finds travels back to the door as light. Beads are drawn
 * on WebGPU (see gpu.ts), trails and found-particles on a 2D canvas above them; without WebGPU the
 * beads are drawn in 2D too. Beside it, a readout of the agents and the real totals.
 *
 * Recalled agents (status 'cached') play the swarm reveal animation; live agents follow their own
 * status. Reduced motion shows the readout only.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createBeadRenderer, type Bead, type BeadRenderer } from './gpu';
import { laneLine } from '../profiles';
import type { Swarm, SwarmAgent } from './data';
import { SwarmStage } from './Stage';
import { useRun } from './useRun';

/** swarm reveal animation */
export const REVEAL_STEP_MS = 90;
/** swarm reveal animation */
export const REVEAL_MAX_MS = 2400;
/** swarm reveal animation */
export const CACHED_FLIGHT_MS = 420;
/** a live agent's flight out to its source */
const LIVE_FLIGHT_MS = 650;
/** found light travelling home to the door */
const RETURN_MS = 600;
/** the swarm folding back into the door when the build settles */
export const COLLAPSE_MS = 650;

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const ease = (t: number) => 1 - (1 - t) ** 3;
const easeIn = (t: number) => t * t * t;
const clamp = (t: number) => Math.max(0, Math.min(1, t));

export interface Track { launch: number; doneAt: number | null; status: SwarmAgent['status']; cached: boolean }

const finished = (s: SwarmAgent['status']) => s === 'done' || s === 'failed' || s === 'cached';

/**
 * When each agent appears: live ones when first seen, recalled ones with the swarm reveal animation.
 * With `all`, every agent already finished when first seen plays the swarm reveal animation too.
 */
export function useLaunches(agents: SwarmAgent[], all = false) {
  const tracks = useRef(new Map<string, Track>());
  const reveal = useRef<{ start: number; n: number } | null>(null);
  const now = performance.now();
  const fresh = agents.filter((a) => (all ? finished(a.status) : a.status === 'cached') && !tracks.current.has(a.id));
  if (fresh.length) {
    const c = reveal.current && now - reveal.current.start < REVEAL_MAX_MS ? reveal.current : (reveal.current = { start: now, n: 0 });
    const gap = Math.min(REVEAL_STEP_MS, REVEAL_MAX_MS / Math.max(1, c.n + fresh.length));
    for (const a of fresh) {
      const launch = c.start + c.n++ * gap;
      tracks.current.set(a.id, { launch, doneAt: a.status === 'cached' ? null : launch + CACHED_FLIGHT_MS, status: a.status, cached: a.status === 'cached' });
    }
  }
  for (const a of agents) {
    const t = tracks.current.get(a.id);
    if (!t) tracks.current.set(a.id, { launch: now, doneAt: a.status === 'running' || a.status === 'queued' ? null : now, status: a.status, cached: false });
    else if (!t.cached && t.status !== a.status) { t.status = a.status; if (a.status !== 'running' && a.status !== 'queued') t.doneAt = Math.max(now, t.launch); }
  }
  return tracks.current;
}

const VERB: Record<SwarmAgent['status'], string> = { queued: 'Waiting on', running: 'Reading', extracting: 'Reading', done: 'Read', failed: 'Could not read', cached: 'Fetched' };
const secs = (ms: number) => (ms < 1000 ? `${(ms / 1000).toFixed(1)} s` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);
const n = (v: number, one: string, many = one + 's') => `${v.toLocaleString('en-CA')} ${v === 1 ? one : many}`;

function Readout({ swarm, visible }: { swarm: Swarm; visible: (a: SwarmAgent) => boolean }) {
  const t = swarm.totals;
  const rows = swarm.agents.filter(visible);
  // what is running first, then the most recent
  const shown = [...rows.filter((a) => a.status === 'running'), ...rows.filter((a) => a.status !== 'running').reverse()].slice(0, 5);
  return (
    <div className="sw-read">
      <div className="sw-tot tnum">
        {[n(t.agents, 'agent'), n(t.sources, 'source'), t.people != null ? n(t.people, 'person', 'people') : null, t.events != null ? n(t.events, 'event') : null].filter(Boolean).join(' · ')}
      </div>
      <ul className="sw-rows">
        {shown.map((a) => {
          const what = a.found ? [a.found.people ? n(a.found.people, 'person', 'people') : null, a.found.events ? n(a.found.events, 'event') : null].filter(Boolean).join(', ') : '';
          return (
            <li key={a.id} className={`sw-row s-${a.status}`}>
              <i className="sw-dot" />
              <span className="sw-lb">{laneLine(a.label) ? <b>{laneLine(a.label)}</b> : <><b>{VERB[a.status]} {a.source}</b>{(() => { const l = a.label.replace(/^Reading\s+/i, '').replace(new RegExp(`^${a.source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*`, 'i'), ''); return l && l !== a.source ? `: ${l}` : ''; })()}</>}</span>
              <span className="sw-meta tnum">
                {a.status === 'cached' ? <em className="sw-mem">fetched</em> : a.ms != null && a.status !== 'running' ? secs(a.ms) : null}
                {what ? <>{a.status === 'cached' || (a.ms != null && a.status !== 'running') ? ' · ' : ''}{what}</> : null}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function SwarmView({ swarm, collapsing = false, height = 188, canvas = true }: { swarm: Swarm; collapsing?: boolean; height?: number; canvas?: boolean }) {
  const still = useMemo(reduced, []);
  const tracks = useLaunches(swarm.agents);
  const [, force] = useState(0);
  // rows appear as their bead launches
  useEffect(() => {
    const pending = [...tracks.values()].some((t) => t.launch > performance.now());
    if (!pending) return;
    const id = setInterval(() => force((x) => x + 1), 120);
    return () => clearInterval(id);
  });
  const visible = (a: SwarmAgent) => still || (tracks.get(a.id)?.launch ?? 0) <= performance.now();
  return (
    <div className="swarm">
      {!still && canvas && <SwarmCanvas swarm={swarm} tracks={tracks} collapsing={collapsing} height={height} />}
      <Readout swarm={swarm} visible={visible} />
    </div>
  );
}

function SwarmCanvas({ swarm, tracks, collapsing, height }: { swarm: Swarm; tracks: Map<string, Track>; collapsing: boolean; height: number }) {
  const wrap = useRef<HTMLDivElement>(null);
  const gpuCv = useRef<HTMLCanvasElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const live = useRef({ swarm, collapsing, collapseAt: 0 });
  live.current.swarm = swarm;
  if (collapsing && !live.current.collapsing) live.current.collapseAt = performance.now();
  live.current.collapsing = collapsing;
  useEffect(() => {
    let raf = 0, stop = false;
    let beads: BeadRenderer | null = null;
    let w = 0, h = height, dpr = 1;
    const resize = () => {
      const el = wrap.current;
      if (!el) return;
      w = el.clientWidth; h = height; dpr = Math.min(2, window.devicePixelRatio || 1);
      for (const c of [gpuCv.current, cv.current]) if (c) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.width = w + 'px'; c.style.height = h + 'px'; }
    };
    resize();
    const ro = new ResizeObserver(resize);
    if (wrap.current) ro.observe(wrap.current);
    if (gpuCv.current) void createBeadRenderer(gpuCv.current).then((r) => { if (stop) r?.destroy(); else { beads = r; if (wrap.current) wrap.current.dataset.gpu = r ? 'webgpu' : '2d'; } });
    const order: string[] = [];
    const frame = () => {
      if (stop) return;
      raf = requestAnimationFrame(frame);
      const ctx = cv.current?.getContext('2d');
      if (!ctx || !w) return;
      const now = performance.now();
      const { swarm, collapsing, collapseAt } = live.current;
      const door = { x: w / 2, y: h - 16 };
      for (const a of swarm.agents) if (!order.includes(a.source)) order.push(a.source);
      const K = Math.max(order.length, 1);
      const centre = (src: string) => {
        const k = order.indexOf(src);
        const ang = Math.PI + ((k + 1) / (K + 1)) * Math.PI;
        return { x: door.x + Math.cos(ang) * w * 0.38, y: door.y + Math.sin(ang) * (h - 78) };
      };
      const perSource = new Map<string, number>();
      const r = Math.max(2.2, 5 - swarm.agents.length / 45);
      const col = (1 - (collapsing ? easeIn(clamp((now - collapseAt) / COLLAPSE_MS)) : 0));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      // the door: a doorway with light in it
      ctx.fillStyle = '#1b1916';
      ctx.fillRect(door.x - 9, door.y - 26, 18, 26);
      ctx.fillStyle = `rgba(246,200,143,${0.55 + 0.35 * Math.sin(now / 400) ** 2})`;
      ctx.fillRect(door.x - 6, door.y - 23, 12, 23);
      // source labels
      ctx.font = '600 10px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = `rgba(107,107,118,${0.9 * col})`;
      for (const s of order) { const c = centre(s); ctx.fillText(s.toUpperCase(), c.x, c.y - 36); }
      const out: Bead[] = [];
      for (const a of swarm.agents) {
        const t = tracks.get(a.id);
        if (!t || t.launch > now) continue;
        const j = perSource.get(a.source) ?? 0;
        perSource.set(a.source, j + 1);
        const c = centre(a.source);
        const ga = j * 2.39996, gr = Math.min(30, 3 + 2.6 * Math.sqrt(j));
        const slot = { x: c.x + Math.cos(ga) * gr, y: c.y + Math.sin(ga) * gr * 0.8 };
        const fl = t.cached ? CACHED_FLIGHT_MS : LIVE_FLIGHT_MS;
        const k = ease(clamp((now - t.launch) / fl)) * col;
        const mid = { x: (door.x + slot.x) / 2, y: Math.min(door.y, slot.y) - 24 };
        const q = (p: number) => ({ x: (1 - p) ** 2 * door.x + 2 * (1 - p) * p * mid.x + p * p * slot.x, y: (1 - p) ** 2 * door.y + 2 * (1 - p) * p * mid.y + p * p * slot.y });
        const at = q(k);
        // the trail home
        ctx.strokeStyle = `rgba(212,85,42,${(a.status === 'failed' ? 0.05 : 0.13) * col})`;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(door.x, door.y - 20);
        ctx.quadraticCurveTo(mid.x, mid.y, at.x, at.y); ctx.stroke();
        // found light travelling back to the door
        const found = (a.found?.people ?? 0) + (a.found?.events ?? 0);
        const back = t.cached ? t.launch + fl * 0.6 : t.doneAt;
        if (found > 0 && back != null && !collapsing) {
          const m = Math.min(4, found);
          for (let i = 0; i < m; i++) {
            const p = clamp((now - back - i * 90) / RETURN_MS);
            if (p <= 0 || p >= 1) continue;
            const pt = q(1 - ease(p));
            ctx.fillStyle = `rgba(246,200,143,${0.95 * (1 - p * 0.4)})`;
            ctx.beginPath(); ctx.arc(pt.x, pt.y, 1.8, 0, Math.PI * 2); ctx.fill();
          }
        }
        const status = a.status === 'running' ? 0 : a.status === 'failed' ? 2 : a.status === 'queued' ? 3 : 1;
        out.push({ x: at.x, y: at.y, r: r * (0.6 + 0.4 * k), alpha: Math.min(1, k * 1.4), status, pulse: status === 0 ? 0.5 + 0.5 * Math.sin(now / 180 + j) : 0 });
      }
      if (beads) beads.draw(out, w, h, dpr, now / 1000);
      else for (const b of out) {
        // 2D fallback: a metal bead with a status rim
        const g = ctx.createRadialGradient(b.x - b.r * 0.35, b.y - b.r * 0.4, b.r * 0.1, b.x, b.y, b.r);
        g.addColorStop(0, '#f3ece2'); g.addColorStop(0.35, '#6e6862'); g.addColorStop(1, '#24211e');
        ctx.globalAlpha = b.alpha * (b.status === 2 ? 0.45 : 1);
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = b.status === 0 ? `rgba(212,85,42,${0.6 + 0.4 * b.pulse})` : b.status === 1 ? '#f6c88f' : '#8a8580';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    };
    raf = requestAnimationFrame(frame);
    return () => { stop = true; cancelAnimationFrame(raf); ro.disconnect(); beads?.destroy(); };
  }, [height, tracks]);
  return (
    <div className="sw-cv" ref={wrap} style={{ height }} aria-hidden>
      <canvas ref={gpuCv} />
      <canvas ref={cv} />
    </div>
  );
}

/** After the build: a small pill that opens the swarm again. A dot shows agents still running. */
export function AgentsPill({ swarm }: { swarm: Swarm }) {
  const [open, setOpen] = useState(false);
  const { counts } = useRun(swarm);
  const working = counts.working ?? 0;
  const line = [working > 0 && counts.agents != null ? `${working} of ${counts.agents} working` : counts.agents != null ? n(counts.agents, 'agent') : null, counts.pages > 0 ? `${n(counts.pages, 'page')} read` : null].filter(Boolean).join(' · ');
  return (
    <section className="cp-sec sw-pill" aria-label="Agents">
      <button type="button" className="sp-rowbtn" aria-expanded={open} onClick={() => setOpen(true)}>
        <b>Agents</b>
        <span className="sp-state tnum">{line}</span>
        <svg className="chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M3 2l3 3-3 3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /></svg>
      </button>
      {open && <SwarmStage swarm={swarm} replay onClose={() => setOpen(false)} />}
    </section>
  );
}
