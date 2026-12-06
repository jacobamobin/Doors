/**
 * Connection arcs: quadratic curves lifted off the ground in 3D, projected each frame into one SVG
 * overlay (crisp, cheap, and hoverable for their evidence). Each draws itself in over ~400 ms.
 */
import { Color, type Vector3 } from 'three/webgpu';
import type { NodeRef } from '@rooms/core';
import type { FlowIn } from './flow';

export interface ArcSpec {
  key: string;
  from: () => Vector3 | null;
  to: () => Vector3 | null;
  strength: 'strong' | 'weak' | 'path' | 'confirmed' | 'dashed' | 'net';
  evidence: string;
  sourceUrl: string;
  /** the two ends, for the flowing light's colours */
  ends?: [NodeRef, NodeRef];
  /** a fixed colour for the whole tie (the person page: orange to you, grey to their collaborators) */
  tone?: 'accent' | 'soft' | 'grey' | 'ink';
  /** how high it rises: 'low' a gentle arch over the rooftops, 'flat' close to the ground (default: by span) */
  arch?: 'low' | 'flat';
  /** ties that start and end at the same place on screen (faces in one stack) draw once */
  merge?: boolean;
  /** px left clear at each end (the line stops at the face's edge instead of crossing it) */
  trim?: number;
  /** a StreetPass tie: dark ink, dashed when brief, heavier the longer you were together, orange dots at the ends */
  pass?: 'brief' | 'talked' | 'hung out';
}

/** how bright and thick a tie's flowing light runs */
const POWER: Record<ArcSpec['strength'], number> = { confirmed: 1, strong: 0.9, path: 0.6, dashed: 0.45, weak: 0.3, net: 0 };

interface Live {
  spec: ArcSpec;
  el: SVGPathElement;
  hit: SVGPathElement;
  /** a bright bead that travels along the arc, for the links that matter */
  pulse: SVGPathElement | null;
  /** the bead's glow: a wide soft dash under it (a CSS drop-shadow re-rasterises every frame it moves) */
  halo: SVGPathElement | null;
  born: number;
  dying: number | null;
  seed: number;
}

const NS = 'http://www.w3.org/2000/svg';
const TONE = { accent: '#d4552a', soft: '#e7a383', grey: '#bdb8b1', ink: '#2b2824' } as const;
const TONE_LIN = { accent: new Color(TONE.accent), soft: new Color(TONE.soft), grey: new Color(TONE.grey), ink: new Color(TONE.ink) };
const PASS_W = { brief: 1.6, talked: 2.2, 'hung out': 3.4 } as const;
/** how a tone sits on the SVG line */
const toneStyle = (el: SVGPathElement, tone: ArcSpec['tone'], pass?: ArcSpec['pass']) => {
  el.style.stroke = tone ? TONE[tone] : '';
  el.style.strokeWidth = pass ? String(PASS_W[pass]) : tone === 'grey' ? '1.4' : tone === 'soft' ? '1.5' : tone === 'accent' ? '2.6' : '';
  if (pass) { el.setAttribute('marker-start', 'url(#arc-pass-dot)'); el.setAttribute('marker-end', 'url(#arc-pass-dot)'); }
  else { el.removeAttribute('marker-start'); el.removeAttribute('marker-end'); }
};
/** How high an arc of this span peaks (m): routes clear the rooftops (the tallest towers are ~300 m) and long ones rise higher. */
export const arcLift = (span: number, net = false, arch?: ArcSpec['arch']) => (net || arch === 'flat' ? Math.min(90, 8 + span * 0.1) : arch === 'low' ? Math.min(420, 40 + span * 0.12) : span < 1500 ? 30 + span * 0.22 : Math.min(5200, 360 + (span - 1500) * 0.2));
const SAMPLES = 28;
/** The polyline less its first `px` screen pixels (cut inside a segment, not at a sample: a long tie's first segment can be hundreds of px). */
function clip(pts: { x: number; y: number }[], px: number) {
  let left = px;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L >= left) { const k = left / (L || 1); return [{ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k }, ...pts.slice(i)]; }
    left -= L;
  }
  return [];
}

export class Arcs {
  private live = new Map<string, Live>();
  private tip: HTMLDivElement;
  private tipKey: string | null = null;
  private off: () => void;
  /** this frame's flowing lights (when a GPU flow layer draws them, the SVG beads are not made) */
  readonly flows: FlowIn[] = [];
  private seq = 0;

  constructor(private svg: SVGSVGElement, host: HTMLElement, private tint?: (n: NodeRef) => Color) {
    // the StreetPass ties' end dots: small orange discs, the same size on screen whatever the line's width
    if (!svg.querySelector('#arc-pass-dot')) {
      const defs = document.createElementNS(NS, 'defs');
      const m = document.createElementNS(NS, 'marker');
      for (const [k, v] of Object.entries({ id: 'arc-pass-dot', viewBox: '0 0 10 10', refX: '5', refY: '5', markerWidth: '7', markerHeight: '7', markerUnits: 'userSpaceOnUse' })) m.setAttribute(k, v);
      const c = document.createElementNS(NS, 'circle');
      for (const [k, v] of Object.entries({ cx: '5', cy: '5', r: '4', fill: TONE.accent, stroke: '#fff', 'stroke-width': '1.5' })) c.setAttribute(k, v);
      m.appendChild(c);
      defs.appendChild(m);
      svg.insertBefore(defs, svg.firstChild);
    }
    this.tip = document.createElement('div');
    this.tip.className = 'arc-tip';
    host.appendChild(this.tip);
    // the tip never outlives the hover: any click, scroll, key or camera move clears it
    const hide = () => this.hideTip();
    window.addEventListener('pointerdown', hide, true);
    window.addEventListener('wheel', hide, { passive: true });
    window.addEventListener('keydown', hide);
    window.addEventListener('blur', hide);
    this.off = () => {
      window.removeEventListener('pointerdown', hide, true);
      window.removeEventListener('wheel', hide);
      window.removeEventListener('keydown', hide);
      window.removeEventListener('blur', hide);
      this.tip.remove();
    };
  }

  hideTip() {
    this.tipKey = null;
    this.tip.classList.remove('on');
  }

  dispose() {
    this.off();
  }

  set(specs: ArcSpec[], now: number) {
    const keep = new Set(specs.map((s) => s.key));
    if (this.tipKey && !keep.has(this.tipKey)) this.hideTip();
    for (const [k, l] of this.live) if (!keep.has(k) && l.dying == null) l.dying = now;
    specs.forEach((spec, i) => {
      const have = this.live.get(spec.key);
      if (have) {
        have.spec = spec;
        toneStyle(have.el, spec.tone, spec.pass);
        if (have.dying != null) { have.dying = null; have.born = now - 0.4; }
        return;
      }
      const el = document.createElementNS(NS, 'path');
      el.setAttribute('class', `arc arc-${spec.strength}`);
      el.setAttribute('pathLength', '1');
      toneStyle(el, spec.tone, spec.pass);
      const hit = document.createElementNS(NS, 'path');
      hit.setAttribute('class', 'arc-hit');
      hit.addEventListener('pointerenter', (e) => this.showTip(spec, e));
      hit.addEventListener('pointermove', (e) => this.moveTip(e));
      hit.addEventListener('pointerleave', () => this.hideTip());
      hit.addEventListener('click', () => { this.hideTip(); if (spec.sourceUrl) window.open(spec.sourceUrl, '_blank', 'noopener'); });
      let pulse: SVGPathElement | null = null, halo: SVGPathElement | null = null;
      if (!this.tint && spec.strength !== 'weak' && spec.strength !== 'net') {
        pulse = document.createElementNS(NS, 'path');
        pulse.setAttribute('class', 'arc-pulse');
        pulse.setAttribute('pathLength', '1');
        pulse.style.animationDelay = `${-((i * 0.37) % 2.6).toFixed(2)}s`;
        pulse.style.filter = 'none';
        halo = pulse.cloneNode() as SVGPathElement;
        halo.style.stroke = 'rgba(212, 85, 42, 0.32)';
        halo.style.strokeWidth = '10';
      }
      this.svg.appendChild(el);
      if (halo) this.svg.appendChild(halo);
      if (pulse) this.svg.appendChild(pulse);
      this.svg.appendChild(hit);
      // stagger so a fan of arcs unfurls rather than popping at once
      this.live.set(spec.key, { spec, el, hit, pulse, halo, born: now + Math.min(i, 24) * 0.018, dying: null, seed: (this.seq++ * 0.618034) % 1 });
    });
  }

  private showTip(spec: ArcSpec, e: PointerEvent) {
    let host = '';
    try { host = new URL(spec.sourceUrl).hostname.replace(/^www\./, ''); } catch { /* no url */ }
    this.tip.innerHTML = '';
    const a = document.createElement('div');
    a.textContent = spec.evidence;
    const b = document.createElement('small');
    b.textContent = host ? `${host} · click to open` : '';
    this.tip.append(a, b);
    this.tip.classList.add('on');
    this.tipKey = spec.key;
    this.moveTip(e);
  }

  private moveTip(e: PointerEvent) {
    this.tip.style.transform = `translate(${Math.min(e.clientX + 14, window.innerWidth - 300)}px, ${Math.max(92, e.clientY - 34)}px)`;
  }

  update(now: number, project: (v: Vector3) => { x: number; y: number; ok: boolean }) {
    this.flows.length = 0;
    const drawn = new Set<string>();
    for (const [k, l] of this.live) {
      const a = l.spec.from(), b = l.spec.to();
      const t = Math.max(0, now - l.born);
      // spring-ish draw-in: fast start, settle by ~0.4 s
      const grow = 1 - Math.exp(-t * 9) * (1 + t * 9);
      const fade = l.dying == null ? 1 : Math.max(0, 1 - (now - l.dying) / 0.25);
      if (fade <= 0 || !a || !b) {
        if (fade <= 0) { l.el.remove(); l.hit.remove(); l.pulse?.remove(); l.halo?.remove(); this.live.delete(k); }
        continue;
      }
      if (l.spec.merge) {
        const pa = project(a), pb = project(b);
        const q = (p: { x: number; y: number }) => `${Math.round(p.x / 10)},${Math.round(p.y / 10)}`;
        const key = q(pa) + '>' + q(pb), rev = q(pb) + '>' + q(pa);
        if (drawn.has(key) || drawn.has(rev) || key === rev) { l.el.setAttribute('d', ''); l.hit.setAttribute('d', ''); continue; }
        drawn.add(key);
      }
      const dx = b.x - a.x, dz = b.z - a.z;
      const span = Math.hypot(dx, dz);
      const lift = arcLift(span, l.spec.strength === 'net', l.spec.arch);
      const cx = (a.x + b.x) / 2, cy = Math.max(a.y, b.y) + lift, cz = (a.z + b.z) / 2;
      let d = '';
      let ok = true;
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i <= SAMPLES; i++) {
        const s = i / SAMPLES, u = 1 - s;
        const v = { x: u * u * a.x + 2 * u * s * cx + s * s * b.x, y: u * u * a.y + 2 * u * s * cy + s * s * b.y, z: u * u * a.z + 2 * u * s * cz + s * s * b.z } as Vector3;
        const p = project(v);
        if (!p.ok) ok = false;
        pts.push(p);
      }
      const tr = l.spec.trim ?? 0;
      const line = tr ? clip(clip(pts, tr).reverse(), tr).reverse() : pts;
      line.forEach((p, i) => { d += (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1); });
      if (line.length < 2) ok = false;
      if (!ok) { l.el.setAttribute('d', ''); l.hit.setAttribute('d', ''); l.pulse?.setAttribute('d', ''); l.halo?.setAttribute('d', ''); continue; }
      l.el.setAttribute('d', d);
      l.hit.setAttribute('d', d);
      const power = POWER[l.spec.strength];
      if (this.tint && power > 0 && l.spec.ends && grow > 0.9) {
        const t = l.spec.tone;
        // a grey or soft tie carries no light: the light is for the way to you
        if (t !== 'grey' && t !== 'soft') this.flows.push({ a, c: { x: cx, y: cy, z: cz }, b, ca: t ? TONE_LIN[t] : this.tint(l.spec.ends[0]), cb: t ? TONE_LIN[t] : this.tint(l.spec.ends[1]), power, alpha: fade, seed: l.seed });
      }
      if (l.spec.pass === 'brief') {
        // dashed: 6 px on, 5 off whatever the length on screen (pathLength is 1), fading in instead of drawing
        let len = 0;
        for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        len = Math.max(1, len);
        l.el.style.strokeDasharray = `${(6 / len).toFixed(5)} ${(5 / len).toFixed(5)}`;
        l.el.style.strokeDashoffset = '0';
        l.el.style.opacity = String(fade * Math.min(1, grow));
      } else {
        l.el.style.strokeDashoffset = String(1 - grow);
        l.el.style.opacity = String(fade);
      }
      if (l.pulse) {
        l.pulse.setAttribute('d', d);
        l.pulse.style.opacity = String(grow > 0.97 ? fade : 0);
        l.halo?.setAttribute('d', d);
        if (l.halo) l.halo.style.opacity = l.pulse.style.opacity;
      }
    }
  }

  clear(now: number) {
    this.set([], now);
  }
}
