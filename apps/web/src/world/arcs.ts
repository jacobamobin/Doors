/**
 * Connection arcs: quadratic curves lifted off the ground in 3D, projected each frame into one SVG
 * overlay (crisp, cheap, and hoverable for their evidence). Each draws itself in over ~400 ms.
 */
import type { Vector3 } from 'three/webgpu';

export interface ArcSpec {
  key: string;
  from: () => Vector3 | null;
  to: () => Vector3 | null;
  strength: 'strong' | 'weak' | 'path' | 'confirmed' | 'dashed' | 'net';
  evidence: string;
  sourceUrl: string;
}

interface Live {
  spec: ArcSpec;
  el: SVGPathElement;
  hit: SVGPathElement;
  /** a bright bead that travels along the arc, for the links that matter */
  pulse: SVGPathElement | null;
  born: number;
  dying: number | null;
}

const NS = 'http://www.w3.org/2000/svg';
const SAMPLES = 28;

export class Arcs {
  private live = new Map<string, Live>();
  private tip: HTMLDivElement;
  private tipKey: string | null = null;
  private off: () => void;

  constructor(private svg: SVGSVGElement, host: HTMLElement) {
    this.tip = document.createElement('div');
    this.tip.className = 'arc-tip';
    // routes glow: a soft blur of the line under the line itself (the SVG side of the bloom)
    if (!svg.querySelector('#arc-glow')) {
      const defs = document.createElementNS(NS, 'defs');
      defs.innerHTML = '<filter id="arc-glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="3.2" result="b"/><feComponentTransfer in="b" result="g"><feFuncA type="linear" slope="0.75"/></feComponentTransfer><feMerge><feMergeNode in="g"/><feMergeNode in="SourceGraphic"/></feMerge></filter>';
      svg.prepend(defs);
    }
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
        if (have.dying != null) { have.dying = null; have.born = now - 0.4; }
        return;
      }
      const el = document.createElementNS(NS, 'path');
      el.setAttribute('class', `arc arc-${spec.strength}`);
      el.setAttribute('pathLength', '1');
      const route = spec.strength === 'path' || spec.strength === 'confirmed';
      if (route) el.setAttribute('filter', 'url(#arc-glow)');
      const hit = document.createElementNS(NS, 'path');
      hit.setAttribute('class', 'arc-hit');
      hit.addEventListener('pointerenter', (e) => this.showTip(spec, e));
      hit.addEventListener('pointermove', (e) => this.moveTip(e));
      hit.addEventListener('pointerleave', () => this.hideTip());
      hit.addEventListener('click', () => { this.hideTip(); if (spec.sourceUrl) window.open(spec.sourceUrl, '_blank', 'noopener'); });
      let pulse: SVGPathElement | null = null;
      if (spec.strength !== 'weak' && spec.strength !== 'net') {
        pulse = document.createElementNS(NS, 'path');
        pulse.setAttribute('class', 'arc-pulse');
        pulse.setAttribute('pathLength', '1');
        if (route) pulse.setAttribute('filter', 'url(#arc-glow)');
        pulse.style.animationDelay = `${-((i * 0.37) % 2.6).toFixed(2)}s`;
      }
      this.svg.appendChild(el);
      if (pulse) this.svg.appendChild(pulse);
      this.svg.appendChild(hit);
      // stagger so a fan of arcs unfurls rather than popping at once
      this.live.set(spec.key, { spec, el, hit, pulse, born: now + Math.min(i, 24) * 0.018, dying: null });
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
    for (const [k, l] of this.live) {
      const a = l.spec.from(), b = l.spec.to();
      const t = Math.max(0, now - l.born);
      // spring-ish draw-in: fast start, settle by ~0.4 s
      const grow = 1 - Math.exp(-t * 9) * (1 + t * 9);
      const fade = l.dying == null ? 1 : Math.max(0, 1 - (now - l.dying) / 0.25);
      if (fade <= 0 || !a || !b) {
        if (fade <= 0) { l.el.remove(); l.hit.remove(); l.pulse?.remove(); this.live.delete(k); }
        continue;
      }
      const dx = b.x - a.x, dz = b.z - a.z;
      const span = Math.hypot(dx, dz);
      const lift = l.spec.strength === 'net' ? Math.min(90, 8 + span * 0.1) : Math.min(260, 16 + span * 0.32);
      const cx = (a.x + b.x) / 2, cy = Math.max(a.y, b.y) + lift, cz = (a.z + b.z) / 2;
      let d = '';
      let ok = true;
      for (let i = 0; i <= SAMPLES; i++) {
        const s = i / SAMPLES, u = 1 - s;
        const v = { x: u * u * a.x + 2 * u * s * cx + s * s * b.x, y: u * u * a.y + 2 * u * s * cy + s * s * b.y, z: u * u * a.z + 2 * u * s * cz + s * s * b.z } as Vector3;
        const p = project(v);
        if (!p.ok) ok = false;
        d += (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1);
      }
      if (!ok) { l.el.setAttribute('d', ''); l.hit.setAttribute('d', ''); l.pulse?.setAttribute('d', ''); continue; }
      l.el.setAttribute('d', d);
      l.hit.setAttribute('d', d);
      l.el.style.strokeDashoffset = String(1 - grow);
      l.el.style.opacity = String(fade);
      if (l.pulse) {
        l.pulse.setAttribute('d', d);
        l.pulse.style.opacity = String(grow > 0.97 ? fade : 0);
      }
    }
  }

  clear(now: number) {
    this.set([], now);
  }
}
