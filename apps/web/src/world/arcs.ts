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
  /** px left clear at each end, per frame (the face ring's radius there): wins over `trim` */
  trimEnds?: () => [number, number];
  /** a StreetPass tie: dark ink, dashed when brief, heavier the longer you were together, orange dots at the ends */
  pass?: 'brief' | 'talked' | 'hung out';
  /** held back by default: drawn only while one of its ends is hovered (keeps the map to a few ties) */
  quiet?: boolean;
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
  /** a soft wide underlay for the orange ties */
  glow: SVGPathElement | null;
  born: number;
  dying: number | null;
  seed: number;
  /** 0..1 eased: a quiet tie shows while its face is hovered */
  q: number;
  /** the fade along a tie whose far end is off screen (made when first needed) */
  grad?: SVGLinearGradientElement;
}

const NS = 'http://www.w3.org/2000/svg';
const TONE = { accent: '#d4552a', soft: '#e7a383', grey: '#bdb8b1', ink: '#2b2824' } as const;
const TONE_LIN = { accent: new Color(TONE.accent), soft: new Color(TONE.soft), grey: new Color(TONE.grey), ink: new Color(TONE.ink) };
const PASS_W = { brief: 1.4, talked: 1.9, 'hung out': 2.6 } as const;
/** one width scale for every tie, three steps: faint (one hop), lineage, the way that matters */
const W3 = { faint: '1', mid: '1.6', main: '2.4' } as const;
const TONE_W = { grey: W3.faint, soft: W3.mid, accent: W3.mid, ink: W3.mid } as const;
const STRENGTH_W: Record<ArcSpec['strength'], string> = { confirmed: W3.main, strong: W3.main, path: W3.main, dashed: W3.mid, weak: W3.mid, net: W3.faint };
/** how a tone sits on the SVG line */
const toneStyle = (el: SVGPathElement, spec: ArcSpec) => {
  const { tone, pass } = spec;
  el.style.stroke = tone ? TONE[tone] : '';
  el.style.strokeWidth = pass ? String(PASS_W[pass]) : tone ? TONE_W[tone] : STRENGTH_W[spec.strength];
  // the soft glow underlay carries the warmth: no drop-shadow filters (they blur and re-rasterise)
  el.style.filter = 'none';
  el.style.strokeLinecap = 'round';
  el.style.strokeLinejoin = 'round';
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
  private layer: SVGGElement;
  private cutMask: SVGMaskElement;
  private cuts: SVGCircleElement[] = [];
  private boxCuts: SVGRectElement[] = [];
  private edgeRects: SVGRectElement[] = [];
  private edgeWH = '';
  /** Lay the feathered edge out for a viewport of w x h px. */
  private edges(w: number, h: number) {
    const key = `${w}x${h}`;
    if (key === this.edgeWH || !w || !h) return;
    this.edgeWH = key;
    const M = 6, F = Math.min(72, w * 0.08, h * 0.08);
    const a = M, b = M + F, cx = w - M - F, cy = h - M - F;
    const boxes: [number, number, number, number][] = [
      [b, b, cx - b, cy - b], // inside
      [a, b, F, cy - b], [cx, b, F, cy - b], [b, a, cx - b, F], [b, cy, cx - b, F], // edges
      [a, a, F, F], [cx, a, F, F], [a, cy, F, F], [cx, cy, F, F], // corners
    ];
    boxes.forEach(([x, y, bw, bh], i) => {
      const r = this.edgeRects[i];
      r.setAttribute('x', x.toFixed(1)); r.setAttribute('y', y.toFixed(1));
      r.setAttribute('width', Math.max(0, bw).toFixed(1)); r.setAttribute('height', Math.max(0, bh).toFixed(1));
    });
  }
  /** the person (or room) hovered: its ties brighten and the rest step back */
  hot: string | null = null;
  /** what the UI covers at each edge (px): ties stop short of it */
  free = { l: 0, t: 0, r: 0, b: 0 };
  /**
   * Calm: nothing is selected, so no tie moves (the lineage stands still and only the hovered face's
   * ties carry light). With an answer or a person open the active ties carry one gentle flow.
   */
  calm = true;

  /** Where the faces are this frame (screen px): ties pass under them. */
  cut(list: { x: number; y: number; r: number }[], boxes: { x: number; y: number; w: number; h: number }[] = []) {
    // pills ("+N" chips) are cut as rounded boxes
    while (this.boxCuts.length < boxes.length) { const c = document.createElementNS(NS, 'rect'); c.setAttribute('fill', '#000'); this.cutMask.appendChild(c); this.boxCuts.push(c); }
    for (let i = 0; i < this.boxCuts.length; i++) {
      const c = this.boxCuts[i], f = boxes[i];
      const w = f ? f.w.toFixed(1) : '0';
      if (c.getAttribute('width') !== w) { c.setAttribute('width', w); c.setAttribute('height', f ? f.h.toFixed(1) : '0'); c.setAttribute('rx', f ? (f.h / 2).toFixed(1) : '0'); }
      if (!f) continue;
      const x = f.x.toFixed(1), y = f.y.toFixed(1);
      if (c.getAttribute('x') !== x) c.setAttribute('x', x);
      if (c.getAttribute('y') !== y) c.setAttribute('y', y);
    }
    while (this.cuts.length < list.length) { const c = document.createElementNS(NS, 'circle'); c.setAttribute('fill', '#000'); this.cutMask.appendChild(c); this.cuts.push(c); }
    for (let i = 0; i < this.cuts.length; i++) {
      const c = this.cuts[i], f = list[i];
      const r = f ? f.r.toFixed(1) : '0';
      if (c.getAttribute('r') !== r) c.setAttribute('r', r);
      if (!f) continue;
      const x = f.x.toFixed(1), y = f.y.toFixed(1);
      if (c.getAttribute('cx') !== x) c.setAttribute('cx', x);
      if (c.getAttribute('cy') !== y) c.setAttribute('cy', y);
    }
  }

  constructor(private svg: SVGSVGElement, host: HTMLElement, private tint?: (n: NodeRef) => Color) {
    // the StreetPass ties' end dots: small orange discs, the same size on screen whatever the line's width
    // ties sit above the city and under the faces: one group, masked where the faces are
    this.layer = document.createElementNS(NS, 'g');
    this.cutMask = document.createElementNS(NS, 'mask');
    this.cutMask.id = 'arc-face-cut';
    for (const [k, v] of Object.entries({ maskUnits: 'userSpaceOnUse', x: '-10000', y: '-10000', width: '30000', height: '30000' })) this.cutMask.setAttribute(k, v);
    // the viewport's edges are feathered: a tie whose far end is off screen fades out before the edge
    // instead of running off it (black outside, white inside, gradients between)
    const grads = document.createElementNS(NS, 'defs');
    const lin = (id: string, x1: number, y1: number, x2: number, y2: number) => {
      const g = document.createElementNS(NS, 'linearGradient');
      for (const [k, v] of Object.entries({ id, x1: String(x1), y1: String(y1), x2: String(x2), y2: String(y2) })) g.setAttribute(k, v);
      g.innerHTML = '<stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/>';
      grads.appendChild(g);
    };
    const rad = (id: string, cx: number, cy: number) => {
      const g = document.createElementNS(NS, 'radialGradient');
      for (const [k, v] of Object.entries({ id, cx: String(cx), cy: String(cy), r: '1', fx: String(cx), fy: String(cy) })) g.setAttribute(k, v);
      g.innerHTML = '<stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/>';
      grads.appendChild(g);
    };
    lin('arc-fl', 0, 0, 1, 0); lin('arc-fr', 1, 0, 0, 0); lin('arc-ft', 0, 0, 0, 1); lin('arc-fb', 0, 1, 0, 0);
    rad('arc-c00', 1, 1); rad('arc-c10', 0, 1); rad('arc-c01', 1, 0); rad('arc-c11', 0, 0);
    this.cutMask.appendChild(grads);
    for (const fill of ['#fff', 'url(#arc-fl)', 'url(#arc-fr)', 'url(#arc-ft)', 'url(#arc-fb)', 'url(#arc-c00)', 'url(#arc-c10)', 'url(#arc-c01)', 'url(#arc-c11)']) {
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('fill', fill);
      this.cutMask.appendChild(r);
      this.edgeRects.push(r);
    }
    this.layer.setAttribute('mask', 'url(#arc-face-cut)');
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
    svg.querySelector('defs')!.appendChild(this.cutMask);
    svg.appendChild(this.layer);
    this.tip = document.createElement('div');
    this.tip.className = 'arc-tip';
    // solid, with a light shadow: it reads over faces and ties
    Object.assign(this.tip.style, { background: '#fff', backdropFilter: 'none', webkitBackdropFilter: 'none', boxShadow: '0 2px 10px rgba(20,20,30,0.14), 0 0 0 1px rgba(20,20,30,0.07)', zIndex: '4' } as Partial<CSSStyleDeclaration>);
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
        toneStyle(have.el, spec);
        if (have.dying != null) { have.dying = null; have.born = now - 0.4; }
        return;
      }
      const el = document.createElementNS(NS, 'path');
      el.setAttribute('class', `arc arc-${spec.strength}`);
      el.setAttribute('pathLength', '1');
      toneStyle(el, spec);
      const hit = document.createElementNS(NS, 'path');
      hit.setAttribute('class', 'arc-hit');
      hit.addEventListener('pointerenter', (e) => this.showTip(spec, e));
      hit.addEventListener('pointermove', (e) => this.moveTip(e));
      hit.addEventListener('pointerleave', () => this.hideTip());
      hit.addEventListener('click', () => { this.hideTip(); if (spec.sourceUrl) window.open(spec.sourceUrl, '_blank', 'noopener'); });
      // no travelling bead and no glow under ties: a tie is a crisp line with round ends, its tier
      // shown by width and colour only
      const pulse: SVGPathElement | null = null, halo: SVGPathElement | null = null, glow: SVGPathElement | null = null;
      this.layer.appendChild(el);
      this.svg.appendChild(hit);
      // stagger so a fan of arcs unfurls rather than popping at once
      this.live.set(spec.key, { spec, el, hit, pulse, halo, glow, born: now + Math.min(i, 24) * 0.018, dying: null, seed: (this.seq++ * 0.618034) % 1, q: 0 });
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
    this.edges(this.svg.clientWidth, this.svg.clientHeight);
    const drawn = new Set<string>();
    for (const [k, l] of this.live) {
      const a = l.spec.from(), b = l.spec.to();
      const t = Math.max(0, now - l.born);
      // spring-ish draw-in: fast start, settle by ~0.4 s
      const grow = 1 - Math.exp(-t * 9) * (1 + t * 9);
      const fade = l.dying == null ? 1 : Math.max(0, 1 - (now - l.dying) / 0.35);
      if (fade <= 0 || !a || !b) {
        if (fade <= 0) { l.el.remove(); l.hit.remove(); l.pulse?.remove(); l.halo?.remove(); l.glow?.remove(); l.grad?.remove(); this.live.delete(k); }
        continue;
      }
      if (l.spec.merge) {
        const pa = project(a), pb = project(b);
        const q = (p: { x: number; y: number }) => `${Math.round(p.x / 10)},${Math.round(p.y / 10)}`;
        const key = q(pa) + '>' + q(pb), rev = q(pb) + '>' + q(pa);
        if (drawn.has(key) || drawn.has(rev) || key === rev) { l.el.setAttribute('d', ''); l.hit.setAttribute('d', ''); l.glow?.setAttribute('d', ''); continue; }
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
      const [ta, tb] = l.spec.trimEnds?.() ?? [l.spec.trim ?? 0, l.spec.trim ?? 0];
      let line = ta || tb ? clip(clip(pts, ta).reverse(), tb).reverse() : pts;
      // a tie to someone off screen is a short stub toward them that fades out, well inside the edge:
      // never a line running off the viewport (both ends off screen: not drawn unless hovered)
      const VW = this.svg.clientWidth || 1, VH = this.svg.clientHeight || 1, M = 28, F = this.free;
      // on screen means in the free area (an end under a side panel counts as off screen)
      const vis = (p: { x: number; y: number }) => p.x > F.l + M && p.x < VW - F.r - M && p.y > F.t + M && p.y < VH - F.b - M;
      let stub = false;
      if (line.length >= 2) {
        const v0 = vis(line[0]), v1 = vis(line[line.length - 1]);
        const hotHere = !!this.hot && !!l.spec.ends && (l.spec.ends[0].id === this.hot || l.spec.ends[1].id === this.hot);
        if (!v0 && !v1 && !hotHere) line = [];
        else if (v0 !== v1) {
          stub = true;
          const from = v0 ? line : [...line].reverse();
          const out: { x: number; y: number }[] = [from[0]];
          let len = 0;
          for (let i = 1; i < from.length && len < 96; i++) {
            const a0 = from[i - 1], b0 = from[i], L = Math.hypot(b0.x - a0.x, b0.y - a0.y);
            const k = Math.min(1, (96 - len) / (L || 1));
            const q = { x: a0.x + (b0.x - a0.x) * k, y: a0.y + (b0.y - a0.y) * k };
            if (!vis(q)) break;
            out.push(q); len += L * k;
          }
          line = out;
        }
      }
      if (stub && line.length >= 2) {
        if (!l.grad) {
          l.grad = document.createElementNS(NS, 'linearGradient');
          l.grad.id = `arc-stub-${this.seq++}`;
          l.grad.setAttribute('gradientUnits', 'userSpaceOnUse');
          l.grad.innerHTML = '<stop offset="0" stop-opacity="1"/><stop offset="1" stop-opacity="0"/>';
          this.svg.querySelector('defs')!.appendChild(l.grad);
        }
        const c = l.spec.tone ? TONE[l.spec.tone] : TONE.accent;
        for (const st of l.grad.children) (st as SVGStopElement).setAttribute('stop-color', c);
        const a0 = line[0], b0 = line[line.length - 1];
        l.grad.setAttribute('x1', a0.x.toFixed(1)); l.grad.setAttribute('y1', a0.y.toFixed(1));
        l.grad.setAttribute('x2', b0.x.toFixed(1)); l.grad.setAttribute('y2', b0.y.toFixed(1));
        l.el.style.stroke = `url(#${l.grad.id})`;
      } else if (l.grad && l.el.style.stroke.startsWith('url')) l.el.style.stroke = l.spec.tone ? TONE[l.spec.tone] : '';
      line.forEach((p, i) => { d += (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1); });
      if (line.length < 2) ok = false;
      if (!ok) { l.el.setAttribute('d', ''); l.hit.setAttribute('d', ''); l.pulse?.setAttribute('d', ''); l.halo?.setAttribute('d', ''); l.glow?.setAttribute('d', ''); continue; }
      l.el.setAttribute('d', d);
      l.hit.setAttribute('d', d);
      l.glow?.setAttribute('d', stub ? '' : d);
      // hover: the hovered one's ties come forward, the rest step back
      const ends = l.spec.ends;
      const hotK = !this.hot ? 1 : ends && (ends[0].id === this.hot || ends[1].id === this.hot) ? 1.25 : 0.28;
      // a quiet tie comes in (over ~300 ms) only while its face is hovered
      l.q += ((l.spec.quiet ? (hotK > 1 ? 1 : 0) : 1) - l.q) * 0.18;
      if (l.q < 0.01) { l.el.style.opacity = '0'; if (l.glow) l.glow.style.opacity = '0'; if (l.pulse) { l.pulse.style.opacity = '0'; if (l.halo) l.halo.style.opacity = '0'; } l.hit.setAttribute('d', ''); continue; }
      const power = POWER[l.spec.strength];
      // one gentle flow, on the active ties only: never while calm unless hovered, never on the faint ones
      const moving = !stub && (!this.calm || hotK > 1) && (l.spec.tone == null || l.spec.tone === 'accent');
      if (this.tint && moving && power > 0 && l.spec.ends && grow > 0.9) {
        const t = l.spec.tone;
        // a grey or soft tie carries no light: the light is for the way to you
        if (t !== 'grey' && t !== 'ink') this.flows.push({ a, c: { x: cx, y: cy, z: cz }, b, ca: t ? TONE_LIN[t] : this.tint(l.spec.ends[0]), cb: t ? TONE_LIN[t] : this.tint(l.spec.ends[1]), power: power * (t === 'soft' ? 0.55 : 1) * Math.min(1, hotK), alpha: fade * Math.min(1, hotK), seed: l.seed });
      }
      if (l.spec.pass === 'brief') {
        // dashed: 6 px on, 5 off whatever the length on screen (pathLength is 1), fading in instead of drawing
        let len = 0;
        for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        len = Math.max(1, len);
        l.el.style.strokeDasharray = `${(6 / len).toFixed(5)} ${(5 / len).toFixed(5)}`;
        l.el.style.strokeDashoffset = '0';
        l.el.style.opacity = String(l.q * fade * Math.min(1, grow) * Math.min(1, hotK));
      } else {
        l.el.style.strokeDashoffset = String(1 - grow);
        // drawn in and faded in together
        l.el.style.opacity = String(l.q * fade * Math.min(1, 0.35 + grow) * Math.min(1, hotK) * (l.spec.tone === 'grey' ? 0.7 : l.spec.tone === 'soft' ? 0.85 : 1));
      }
      if (l.glow) {
        l.glow.style.strokeDashoffset = String(1 - grow);
        l.glow.style.opacity = String(l.q * fade * grow * (hotK > 1 ? 0.3 : l.spec.tone === 'soft' ? 0.1 : 0.16) * Math.min(1, hotK));
      }
      if (l.pulse) {
        l.pulse.setAttribute('d', d);
        l.pulse.style.opacity = String(grow > 0.97 && moving ? fade * Math.min(1, hotK) : 0);
        l.halo?.setAttribute('d', d);
        if (l.halo) l.halo.style.opacity = l.pulse.style.opacity;
      }
    }
  }

  clear(now: number) {
    this.set([], now);
  }
}
