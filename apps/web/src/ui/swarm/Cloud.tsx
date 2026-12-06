'use client';
/**
 * The agent cloud: every agent of the run as a soft bubble around you, clustered by what it is working on (the
 * person it is researching, else the site), drifting gently. A bubble shows the person's photo when the session
 * has one, else the site's icon; its ring says its state (orange and pulsing while a call is in flight, a calm
 * lavender for work recalled from memory, faded when done, muted grey when it failed). A saved finding swells the
 * bubble and floats its one-line claim. One canvas, one loop (about 30 fps), so 128 bubbles stay smooth.
 *
 * Used by the launch sequence (the cloud forming) and the fleet view (the cloud at full size). Everything it
 * draws comes from the nodes it is given; it invents nothing.
 */
import { useEffect, useRef, useState } from 'react';
import { loadImage } from '../images';
import { brandIconSrc } from '../brandIcons';
import { portraitSrc } from '@/world/atlas';

export type CloudState = 'live' | 'save' | 'mem' | 'done' | 'failed' | 'open' | 'idle';
export interface CloudNode {
  id: string;
  state: CloudState;
  /** the cluster: a person's name or a site; '' sits in the soft halo around you */
  group: string;
  host: string | null;
  photo: string | null;
  /** shown on hover */
  name: string;
  detail?: string | null;
  /** when it last saved a finding (performance.now() time), and the finding's claim */
  flashAt?: number | null;
  claim?: string | null;
}

const ACC = '212, 85, 42';
const MEM = '#b9b4d6';
const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
/** a site's icon: its official brand icon when it has one, else its own favicon through the proxy */
export const iconSrc = (host: string) => brandIconSrc(host) ?? `/portrait?u=${encodeURIComponent(`https://${host}/favicon.ico`)}&s=64`;

/** images for the canvas, loaded through the shared queue; null while loading or when there is none */
const imgs = new Map<string, HTMLImageElement | null | 'wait'>();
function img(src: string | null): HTMLImageElement | null {
  if (!src) return null;
  const v = imgs.get(src);
  if (v === undefined) { imgs.set(src, 'wait'); loadImage(src, true).then((i) => imgs.set(src, i)); return null; }
  return v === 'wait' ? null : v;
}

interface Body { x: number; y: number; vx: number; vy: number; born: number; seed: number }

export function AgentCloud({ nodes, you, youName, slots = 0, className = '', onPick, label }: {
  nodes: CloudNode[]; you: string | null; youName: string; className?: string; onPick?: (id: string) => void; label?: string;
  /** the run's open slots, drawn as one soft ring of ticks around you (switched on in a wave as the number arrives) */
  slots?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ nodes, you, youName, slots });
  latest.current = { nodes, you, youName, slots };
  const slotsOn = useRef<{ n: number; at: number }>({ n: 0, at: 0 });
  const bodies = useRef(new Map<string, Body>());
  const hot = useRef<{ id: string; x: number; y: number } | null>(null);
  const [tip, setTip] = useState<{ n: CloudNode; x: number; y: number } | null>(null);

  useEffect(() => {
    const c = cv.current, b = box.current;
    if (!c || !b) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const still = reduced();
    let w = 0, h = 0, last = 0, stop = false, raf = 0;
    const size = () => {
      const r = b.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = r.width; h = r.height;
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(b);

    const frame = () => {
      if (stop) return;
      const t = performance.now();
      if (t - last < 30) return;
      const dt = Math.min(3, (t - last) / 33);
      last = t;
      const { nodes: ns, you: youUrl, youName: yn, slots: sl } = latest.current;
      if (sl !== slotsOn.current.n) slotsOn.current = { n: sl, at: t };
      const cx = w / 2, cy = h / 2;
      const span = Math.min(w, h);
      const youR = Math.max(22, Math.min(48, span * 0.085));
      // bubble size from how many share the space
      const r0 = Math.max(5, Math.min(16, Math.sqrt((w * h * 0.5) / Math.max(1, ns.length)) * 0.3));
      // clusters: the biggest groups get anchors on a ring around you
      const counts = new Map<string, number>();
      for (const n of ns) if (n.group) counts.set(n.group, (counts.get(n.group) ?? 0) + 1);
      const groups = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([g]) => g);
      const ringR = Math.min(w * 0.36, h * 0.36);
      const anchor = new Map<string, [number, number]>();
      groups.forEach((g, i) => {
        const a = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(groups.length, 3) + 0.3;
        anchor.set(g, [cx + Math.cos(a) * ringR * (w > h ? 1.15 : 1), cy + Math.sin(a) * ringR * 0.85]);
      });
      // bodies: new ones rise from you; gone ones leave
      const alive = new Set<string>();
      ns.forEach((n, i) => {
        alive.add(n.id);
        if (!bodies.current.has(n.id)) {
          const a = (i * 2.399) % (Math.PI * 2);
          bodies.current.set(n.id, { x: cx + Math.cos(a) * youR, y: cy + Math.sin(a) * youR, vx: Math.cos(a) * 2, vy: Math.sin(a) * 2, born: t, seed: (i * 9301 + 49297) % 233280 / 233280 });
        }
      });
      for (const k of [...bodies.current.keys()]) if (!alive.has(k)) bodies.current.delete(k);
      const list = ns.map((n) => ({ n, b: bodies.current.get(n.id)!, r: radius(n, r0, t) }));
      // forces: toward the cluster's anchor (or the halo around you), apart from each other, out of your circle
      const steps = still ? 1 : 1;
      for (let s = 0; s < steps; s++) {
        for (const { n, b: p, seed } of list.map((q) => ({ ...q, seed: q.b.seed }))) {
          const an = anchor.get(n.group);
          let tx: number, ty: number;
          if (an) { tx = an[0]; ty = an[1]; }
          else { const a = seed * Math.PI * 2 + t / 40000; const rr = youR + r0 * 3 + seed * ringR * 0.45; tx = cx + Math.cos(a) * rr; ty = cy + Math.sin(a) * rr; }
          // a gentle drift
          if (!still) { tx += Math.sin(t / 2400 + seed * 40) * r0 * 0.6; ty += Math.cos(t / 2900 + seed * 30) * r0 * 0.6; }
          p.vx += (tx - p.x) * 0.012 * dt; p.vy += (ty - p.y) * 0.012 * dt;
        }
        for (let i = 0; i < list.length; i++) {
          const A = list[i];
          for (let j = i + 1; j < list.length; j++) {
            const B = list[j];
            const dx = B.b.x - A.b.x, dy = B.b.y - A.b.y;
            const min = A.r + B.r + 3;
            const d2 = dx * dx + dy * dy;
            if (d2 >= min * min || d2 === 0) continue;
            const d = Math.sqrt(d2), push = ((min - d) / d) * 0.5;
            A.b.x -= dx * push; A.b.y -= dy * push; B.b.x += dx * push; B.b.y += dy * push;
          }
          const dx = A.b.x - cx, dy = A.b.y - cy, d = Math.hypot(dx, dy) || 1, min = youR + A.r + (latest.current.slots > 0 ? 28 : 6);
          if (d < min) { A.b.x = cx + (dx / d) * min; A.b.y = cy + (dy / d) * min; }
        }
        for (const { b: p, r } of list) {
          p.vx *= 0.82; p.vy *= 0.82;
          p.x += p.vx * dt; p.y += p.vy * dt;
          p.x = Math.max(r + 2, Math.min(w - r - 2, p.x)); p.y = Math.max(r + 2, Math.min(h - r - 2, p.y));
        }
      }

      ctx.clearRect(0, 0, w, h);
      // threads from each cluster to you
      ctx.lineWidth = 1;
      for (const [g, [ax, ay]] of anchor) {
        const live = list.some((q) => q.n.group === g && (q.n.state === 'live' || q.n.state === 'save'));
        ctx.strokeStyle = `rgba(${ACC}, ${live ? 0.22 : 0.1})`;
        ctx.setLineDash([3, 5]);
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(ax, ay); ctx.stroke();
      }
      ctx.setLineDash([]);
      // the run's slots: a ring of ticks around you, switching on in a wave
      if (sl > 0) {
        const rr = youR + 18, k = still ? 1 : Math.min(1, (t - slotsOn.current.at) / 900);
        ctx.lineWidth = 2; ctx.lineCap = 'round';
        for (let i = 0; i < sl; i++) {
          const on = i / sl <= k;
          const a = -Math.PI / 2 + (2 * Math.PI * i) / sl;
          ctx.strokeStyle = on ? `rgba(${ACC}, ${0.35 + (still ? 0 : 0.15 * Math.sin(t / 500 + i * 0.3))})` : 'rgba(20,20,30,0.1)';
          ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); ctx.lineTo(cx + Math.cos(a) * (rr + 5), cy + Math.sin(a) * (rr + 5)); ctx.stroke();
        }
        ctx.lineCap = 'butt';
      }
      // bubbles
      for (const { n, b: p, r } of list) drawNode(ctx, n, p, r, t, still);
      // you
      ctx.save();
      ctx.shadowColor = 'rgba(20,20,30,0.14)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 4;
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(cx, cy, youR + 4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      const halo = still ? 0.3 : 0.25 + 0.15 * Math.sin(t / 700);
      ctx.strokeStyle = `rgba(${ACC}, ${halo})`; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(cx, cy, youR + 10 + (still ? 0 : 2 * Math.sin(t / 700)), 0, Math.PI * 2); ctx.stroke();
      const yi = img(portraitSrc(youUrl, 192));
      ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, youR, 0, Math.PI * 2); ctx.clip();
      if (yi) drawCover(ctx, yi, cx - youR, cy - youR, youR * 2);
      else { ctx.fillStyle = `rgba(${ACC}, 0.12)`; ctx.fillRect(cx - youR, cy - youR, youR * 2, youR * 2); ctx.fillStyle = '#a8401c'; ctx.font = `600 ${Math.round(youR * 0.62)}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(initialsOf(yn), cx, cy + 1); }
      ctx.restore();
      // cluster names
      ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      for (const [g, [ax, ay]] of anchor) {
        const mine = list.filter((q) => q.n.group === g);
        const top = Math.min(...mine.map((q) => q.b.y - q.r));
        const ty = Math.max(14, (Number.isFinite(top) ? top : ay) - 8);
        const txt = g;
        const tw = ctx.measureText(txt).width;
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath(); ctx.roundRect(ax - tw / 2 - 7, ty - 13, tw + 14, 19, 9); ctx.fill();
        ctx.fillStyle = '#3a3a44'; ctx.fillText(txt, ax, ty);
      }
      // the newest claims float up from where they landed
      let shown = 0;
      ctx.font = '500 12px system-ui, sans-serif';
      for (const { n, b: p, r } of [...list].filter((q) => q.n.claim && q.n.flashAt != null && t - q.n.flashAt < 2600).sort((a, b) => (b.n.flashAt ?? 0) - (a.n.flashAt ?? 0))) {
        if (shown++ >= 3) break;
        const age = (t - (n.flashAt ?? t)) / 2600;
        const txt = clip(ctx, n.claim!, Math.min(260, w * 0.6));
        const tw = ctx.measureText(txt).width;
        const x = Math.max(tw / 2 + 8, Math.min(w - tw / 2 - 8, p.x)), y = p.y - r - 12 - age * 18;
        ctx.globalAlpha = age < 0.75 ? 1 : 1 - (age - 0.75) / 0.25;
        ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(20,20,30,0.12)'; ctx.shadowBlur = 10;
        ctx.beginPath(); ctx.roundRect(x - tw / 2 - 8, y - 14, tw + 16, 22, 11); ctx.fill();
        ctx.shadowBlur = 0; ctx.fillStyle = '#a8401c'; ctx.fillText(txt, x, y + 1);
        ctx.globalAlpha = 1;
      }
      const hv = hot.current;
      if (hv) { const q = list.find((l) => l.n.id === hv.id); if (q) { ctx.strokeStyle = `rgba(${ACC}, 0.9)`; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(q.b.x, q.b.y, q.r + 3, 0, Math.PI * 2); ctx.stroke(); } }
    };
    // settle at once under reduced motion; otherwise one loop, with a timer that keeps it going when frames are not delivered
    if (still) { for (let i = 0; i < 160; i++) { last = 0; frame(); } }
    const loop = () => { frame(); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    const watch = setInterval(() => { if (performance.now() - last > 250) frame(); }, still ? 1000 : 120);
    return () => { stop = true; cancelAnimationFrame(raf); clearInterval(watch); ro.disconnect(); };
  }, []);

  const find = (e: React.PointerEvent) => {
    const b = box.current;
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let best: { n: CloudNode; d: number; x: number; y: number } | null = null;
    for (const n of latest.current.nodes) {
      const p = bodies.current.get(n.id);
      if (!p) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < 22 && (!best || d < best.d)) best = { n, d, x: p.x, y: p.y };
    }
    return best;
  };
  return (
    <div
      ref={box}
      className={`acl ${className}`}
      role="img"
      aria-label={label ?? `${nodes.length} agents`}
      onPointerMove={(e) => { const f = find(e); hot.current = f ? { id: f.n.id, x: f.x, y: f.y } : null; setTip(f ? { n: f.n, x: f.x, y: f.y } : null); }}
      onPointerLeave={() => { hot.current = null; setTip(null); }}
      onClick={(e) => { const f = find(e as unknown as React.PointerEvent); if (f && onPick) onPick(f.n.id); }}
      style={{ cursor: tip && onPick ? 'pointer' : undefined }}
    >
      <canvas ref={cv} aria-hidden />
      {tip && (
        <div className="acl-tip" style={{ left: tip.x, top: tip.y }}>
          <b>{tip.n.name}</b>
          <span>{WORDS[tip.n.state]}{tip.n.detail ? ` · ${tip.n.detail}` : ''}</span>
        </div>
      )}
    </div>
  );
}

const WORDS: Record<CloudState, string> = { live: 'working now', save: 'saving a finding', mem: 'recalled from memory', done: 'done', failed: 'could not finish', open: 'ready', idle: 'waiting' };

function radius(n: CloudNode, r0: number, t: number) {
  const base = n.state === 'live' || n.state === 'save' ? r0 * 1.12 : n.state === 'open' || n.state === 'idle' ? r0 * 0.42 : n.state === 'failed' ? r0 * 0.7 : r0;
  const f = n.flashAt != null ? (t - n.flashAt) / 900 : 2;
  return f >= 0 && f < 1 ? base * (1 + 0.55 * Math.sin(Math.PI * f)) : base;
}

function drawNode(ctx: CanvasRenderingContext2D, n: CloudNode, p: Body, r: number, t: number, still: boolean) {
  const grow = still ? 1 : Math.min(1, (t - p.born) / 500);
  if (grow <= 0) return;
  const rr = r * (0.4 + 0.6 * grow);
  ctx.save();
  ctx.globalAlpha = n.state === 'failed' ? 0.4 * grow : n.state === 'done' ? 0.75 * grow : grow;
  // glow while working, and when a finding lands
  const f = n.flashAt != null ? (t - n.flashAt) / 900 : 2;
  if (f >= 0 && f < 1) {
    ctx.fillStyle = `rgba(${ACC}, ${0.28 * (1 - f)})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, rr + 6 + 14 * f, 0, Math.PI * 2); ctx.fill();
  } else if ((n.state === 'live' || n.state === 'save') && !still) {
    const k = 0.5 + 0.5 * Math.sin(t / 260 + p.seed * 20);
    ctx.fillStyle = `rgba(${ACC}, ${0.1 + 0.12 * k})`;
    ctx.beginPath(); ctx.arc(p.x, p.y, rr + 3 + 4 * k, 0, Math.PI * 2); ctx.fill();
  }
  if (n.state === 'open' || n.state === 'idle') {
    ctx.fillStyle = n.state === 'open' ? `rgba(${ACC}, 0.09)` : '#fff';
    ctx.strokeStyle = n.state === 'open' ? `rgba(${ACC}, 0.45)` : 'rgba(20,20,30,0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.shadowColor = 'rgba(20,20,30,0.12)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 1.5;
  ctx.fillStyle = n.state === 'mem' ? '#eeecf6' : '#fff';
  ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, Math.PI * 2); ctx.fill();
  ctx.shadowColor = 'transparent';
  const face = img(portraitSrc(n.photo, 128));
  const icon = n.host ? img(iconSrc(n.host)) : null;
  if (face) {
    ctx.save(); ctx.beginPath(); ctx.arc(p.x, p.y, rr - 1.5, 0, Math.PI * 2); ctx.clip();
    drawCover(ctx, face, p.x - rr, p.y - rr, rr * 2);
    ctx.restore();
    // the site it is on, as a small badge
    if (icon && rr >= 11) {
      const br = Math.max(6, rr * 0.38), bx = p.x + rr * 0.72, by = p.y + rr * 0.72;
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
      ctx.drawImage(icon, bx - br * 0.7, by - br * 0.7, br * 1.4, br * 1.4);
    }
  } else if (icon && rr >= 6) {
    const s = rr * 1.05;
    ctx.globalAlpha *= n.state === 'mem' ? 0.7 : 1;
    ctx.drawImage(icon, p.x - s / 2, p.y - s / 2, s, s);
    ctx.globalAlpha = n.state === 'failed' ? 0.4 * grow : grow;
  } else {
    ctx.fillStyle = n.state === 'mem' ? MEM : `rgba(${ACC}, 0.7)`;
    ctx.beginPath(); ctx.arc(p.x, p.y, rr * 0.38, 0, Math.PI * 2); ctx.fill();
  }
  ctx.lineWidth = n.state === 'live' || n.state === 'save' ? 2.2 : 1.4;
  ctx.strokeStyle = n.state === 'mem' ? MEM : n.state === 'failed' ? 'rgba(20,20,30,0.25)' : n.state === 'done' ? `rgba(${ACC}, 0.45)` : `rgb(${ACC})`;
  ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

function drawCover(ctx: CanvasRenderingContext2D, im: HTMLImageElement, x: number, y: number, s: number) {
  const k = Math.max(s / im.naturalWidth, s / im.naturalHeight);
  const iw = im.naturalWidth * k, ih = im.naturalHeight * k;
  ctx.drawImage(im, x + (s - iw) / 2, y + (s - ih) / 2, iw, ih);
}

const initialsOf = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || 'You';
function clip(ctx: CanvasRenderingContext2D, s: string, max: number) {
  if (ctx.measureText(s).width <= max) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ctx.measureText(s.slice(0, m) + '…').width <= max) lo = m; else hi = m - 1; }
  return s.slice(0, lo).trimEnd() + '…';
}
