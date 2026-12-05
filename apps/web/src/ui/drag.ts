/**
 * Grab anything: a person, an event or a place, from the map or from any card. The ghost lifts,
 * trails the cursor on a spring and tilts with its velocity. Drop it on the ask bar for a chip, or a
 * person on another person for the path between them.
 */
import type { NodeRef } from '@rooms/core';
import { rooms } from '@/state/store';
import { nodeName, sameRef } from '@/state/graph';
import { world } from '@/world/instance';
import { portraitSrc, initials, tint } from '@/world/atlas';

interface DragState {
  ref: NodeRef;
  el: HTMLDivElement;
  x: number; y: number; vx: number; vy: number;
  px: number; py: number;
  originX: number; originY: number;
  over: 'ask' | NodeRef | null;
  done: 'drop' | 'cancel' | null;
  t: number;
}

let drag: DragState | null = null;
let raf = 0;
let last = 0;

function ghostFor(ref: NodeRef): HTMLDivElement {
  const g = rooms().graph;
  const el = document.createElement('div');
  el.className = 'drag-ghost';
  if (ref.kind === 'person' && g?.people[ref.id]) {
    const p = g.people[ref.id];
    const [a, b] = tint(p.name);
    const av = document.createElement('div');
    av.className = 'ghost-av';
    av.style.background = `linear-gradient(135deg, ${a}, ${b})`;
    av.textContent = initials(p.name);
    const src = portraitSrc(p.photoUrl);
    if (src) {
      const img = document.createElement('img');
      img.src = src;
      img.alt = '';
      img.draggable = false;
      img.onerror = () => img.remove();
      av.appendChild(img);
    }
    el.appendChild(av);
  } else {
    el.classList.add('pill');
    const i = document.createElement('i');
    i.className = ref.kind === 'event' ? 'pill-ev' : 'pill-pl';
    const s = document.createElement('span');
    s.textContent = g ? nodeName(g, ref) : '';
    el.append(i, s);
  }
  document.body.appendChild(el);
  return el;
}

function askEl(): HTMLElement | null {
  return document.querySelector('[data-drop="ask"]');
}

function frame(now: number) {
  const d = drag;
  if (!d) return;
  const dt = Math.min(0.033, (now - last) / 1000 || 0.016);
  last = now;
  d.t += dt;
  const gx = d.done === 'cancel' ? d.originX : d.px, gy = d.done === 'cancel' ? d.originY : d.py;
  const k = d.done ? 170 : 520, c = 2 * Math.sqrt(k) * 0.72;
  d.vx += (k * (gx - d.x) - c * d.vx) * dt;
  d.vy += (k * (gy - d.y) - c * d.vy) * dt;
  d.x += d.vx * dt;
  d.y += d.vy * dt;
  const tilt = Math.max(-18, Math.min(18, d.vx * 0.022));
  const lift = d.done ? Math.max(0.6, 1.14 - d.t * 2) : Math.min(1.14, 1 + d.t * 1.6);
  d.el.style.transform = `translate3d(${d.x}px, ${d.y}px, 0) translate(-50%, -50%) rotate(${tilt}deg) scale(${lift})`;
  if (d.done) {
    const op = Math.max(0, 1 - d.t * 3.2);
    d.el.style.opacity = String(op);
    if (op <= 0 || (d.done === 'cancel' && Math.hypot(d.x - d.originX, d.y - d.originY) < 2)) {
      d.el.remove();
      world()?.setDragging(null);
      drag = null;
      return;
    }
  }
  raf = requestAnimationFrame(frame);
}

function setNear(px: number, py: number): 'ask' | null {
  const a = askEl();
  if (!a) return null;
  const r = a.getBoundingClientRect();
  const dx = Math.max(r.left - px, 0, px - r.right), dy = Math.max(r.top - py, 0, py - r.bottom);
  const dist = Math.hypot(dx, dy);
  const near = Math.max(0, 1 - dist / 220);
  a.style.setProperty('--near', near.toFixed(3));
  const over = dist < 18;
  a.classList.toggle('over', over);
  return over ? 'ask' : null;
}

function onMove(e: PointerEvent) {
  if (!drag || drag.done) return;
  drag.px = e.clientX;
  drag.py = e.clientY;
  let over: DragState['over'] = setNear(e.clientX, e.clientY);
  if (!over && drag.ref.kind === 'person') {
    const hit = world()?.pick(e.clientX, e.clientY) ?? null;
    if (hit && hit.kind === 'person' && !sameRef(hit, drag.ref)) over = hit;
  }
  drag.over = over;
  rooms().hover(over && typeof over !== 'string' ? over : null);
}

function onUp() {
  const d = drag;
  if (!d || d.done) return;
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  window.removeEventListener('pointercancel', onUp);
  const a = askEl();
  if (a) { a.style.setProperty('--near', '0'); a.classList.remove('over'); }
  d.t = 0;
  if (d.over === 'ask') {
    rooms().addChip(d.ref);
    d.done = 'drop';
    // fly into the bar
    const r = a!.getBoundingClientRect();
    d.px = r.left + 40; d.py = r.top + r.height / 2;
  } else if (d.over && typeof d.over !== 'string') {
    window.dispatchEvent(new CustomEvent('rooms:path', { detail: { a: d.ref, b: d.over } }));
    d.done = 'drop';
  } else d.done = 'cancel';
  rooms().hover(null);
}

/** Begin a drag. `origin` is where the ghost returns to if dropped nowhere. */
export function startDrag(ref: NodeRef, e: { clientX: number; clientY: number }, origin?: { x: number; y: number }) {
  if (drag) { drag.el.remove(); drag = null; }
  const el = ghostFor(ref);
  const ox = origin?.x ?? e.clientX, oy = origin?.y ?? e.clientY;
  drag = { ref, el, x: ox, y: oy, vx: 0, vy: 0, px: e.clientX, py: e.clientY, originX: ox, originY: oy, over: null, done: null, t: 0 };
  world()?.setDragging(ref);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  last = performance.now();
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(frame);
}

/** Pointer-down helper for DOM portraits: drag after 4 px of movement, otherwise it is a click. */
export function grabbable(ref: NodeRef, onClick?: () => void) {
  return (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const move = (m: PointerEvent) => {
      if (Math.hypot(m.clientX - sx, m.clientY - sy) < 4) return;
      cleanup();
      startDrag(ref, m, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
    };
    const up = () => { cleanup(); onClick?.(); };
    const cleanup = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
}
