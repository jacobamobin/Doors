/**
 * The map's own controls, bottom right: a 2D / 3D pill, a compass (north up) and home. Plain DOM
 * with inline styles so they live with the world; T toggles 2D / 3D from anywhere but a text field.
 */
export type ViewMode = '2d' | '3d';

export interface MapControlsUi {
  /** the mode shown as selected */
  setMode(m: ViewMode): void;
  /** the compass needle follows the map's bearing (radians, 0 = north up) */
  setBearing(rad: number): void;
  /** shown only where the map is (hidden in the network view and before the world is up) */
  setVisible(on: boolean): void;
  /** stand clear of something docked bottom right (its top edge, px from the bottom) */
  setBottom(px: number): void;
  setRight(px: number): void;
  /** the map was turned by hand: the hint has done its job and fades for good */
  turned(): void;
  dispose(): void;
}

const INK = '#26262c', MUTED = '#6b6a70', ACCENT = '#d4552a';
const font = '600 12px/1 Inter, system-ui, sans-serif';
const surface = { background: 'rgba(255,255,255,0.96)', boxShadow: '0 1px 2px rgba(20,20,30,0.08), 0 4px 14px rgba(20,20,30,0.08), inset 0 0 0 1px rgba(20,20,30,0.07)' };

/** a touch screen: every control is at least 40 px to the finger */
const coarse = () => typeof window !== 'undefined' && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/** the headset table: `available` says whether to show the button, `enter` runs inside the click */
export interface XrEntry { available(): Promise<boolean>; enter(): void }

export function mountMapControls(host: HTMLElement, on: { mode(m: ViewMode): void; north(): void; home(): void; turn?(rad: number): void; xr?: XrEntry }): MapControlsUi {
  const box = document.createElement('div');
  Object.assign(box.style, { position: 'absolute', right: '16px', bottom: '34px', transition: 'opacity 0.25s, bottom 0.3s', display: 'flex', alignItems: 'center', gap: '8px', zIndex: '5', pointerEvents: 'auto' } as Partial<CSSStyleDeclaration>);
  box.setAttribute('role', 'toolbar');
  box.setAttribute('aria-label', 'Map controls');
  const stop = (e: Event) => e.stopPropagation();
  box.addEventListener('pointerdown', stop);
  box.addEventListener('wheel', stop, { passive: true });
  box.addEventListener('dblclick', stop);

  const round = (label: string, svg: string, cb: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.innerHTML = svg;
    const px = coarse() ? '40px' : '34px';
    Object.assign(b.style, { width: px, height: px, borderRadius: '999px', border: 'none', display: 'grid', placeItems: 'center', cursor: 'pointer', color: INK, padding: '0', ...surface } as Partial<CSSStyleDeclaration>);
    b.addEventListener('click', cb);
    return b;
  };
  const home = round('Back to the default view', '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M2.5 7.2 8 2.8l5.5 4.4V13a.6.6 0 0 1-.6.6H9.6V10H6.4v3.6H3.1a.6.6 0 0 1-.6-.6z"/></svg>', on.home);
  const compass = round('North up (drag to turn the map)', '<svg width="16" height="16" viewBox="0 0 16 16"><g class="n"><path d="M8 1.8 10.4 8H5.6z" fill="' + ACCENT + '"/><path d="M8 14.2 5.6 8h4.8z" fill="#c9c6c1"/></g></svg>', on.north);
  const needle = compass.querySelector('g') as SVGGElement;
  needle.style.transformOrigin = '8px 8px';
  // the compass is also a dial: drag round it (or sideways) to turn the map; a click still sets north up
  {
    let from: number | null = null, moved = 0, lastX = 0;
    const angleAt = (e: PointerEvent) => { const r = compass.getBoundingClientRect(); return Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)); };
    compass.style.touchAction = 'none';
    compass.addEventListener('pointerdown', (e) => { from = angleAt(e); lastX = e.clientX; moved = 0; compass.setPointerCapture(e.pointerId); });
    compass.addEventListener('pointermove', (e) => {
      if (from == null) return;
      const a = angleAt(e);
      let d = a - from;
      if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
      // close to the centre the angle is noise: read a sideways drag instead
      const r = compass.getBoundingClientRect(), far = Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2)) > 10;
      const turn = far ? d : (e.clientX - lastX) * 0.012;
      from = a; lastX = e.clientX;
      moved += Math.abs(turn);
      if (moved > 0.04) on.turn?.(turn);
    });
    const end = () => { from = null; };
    compass.addEventListener('pointerup', end);
    compass.addEventListener('pointercancel', end);
    // a drag is not a click
    compass.addEventListener('click', (e) => { if (moved > 0.04) { e.stopImmediatePropagation(); e.preventDefault(); } moved = 0; }, { capture: true });
  }

  const pill = document.createElement('div');
  pill.setAttribute('role', 'radiogroup');
  pill.setAttribute('aria-label', 'Map view (T)');
  Object.assign(pill.style, { display: 'flex', padding: '3px', borderRadius: '999px', ...surface } as Partial<CSSStyleDeclaration>);
  const seg = (m: ViewMode) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = m.toUpperCase();
    b.title = `${m.toUpperCase()} view (T)`;
    b.setAttribute('role', 'radio');
    Object.assign(b.style, { height: coarse() ? '34px' : '28px', minWidth: coarse() ? '44px' : '38px', padding: '0 10px', borderRadius: '999px', border: 'none', cursor: 'pointer', font, letterSpacing: '0.02em', transition: 'background 0.2s, color 0.2s', background: 'transparent', color: MUTED } as Partial<CSSStyleDeclaration>);
    b.addEventListener('click', () => on.mode(m));
    return b;
  };
  const b2 = seg('2d'), b3 = seg('3d');
  pill.append(b2, b3);
  box.append(home, compass, pill);
  host.appendChild(box);

  // "View in space": only where a headset session can start (Apple Vision Pro Safari), or ?xr=emu
  if (on.xr) {
    const xr = on.xr;
    const b = document.createElement('button');
    b.type = 'button';
    b.title = 'See the map as a 3D model in your room';
    b.innerHTML = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M8 1.8 13.6 5v6L8 14.2 2.4 11V5z"/><path d="M2.6 5.1 8 8.2l5.4-3.1M8 8.2v5.8"/></svg><span>View in space</span>';
    Object.assign(b.style, { height: coarse() ? '40px' : '34px', padding: '0 12px 0 10px', borderRadius: '999px', border: 'none', display: 'none', alignItems: 'center', gap: '6px', cursor: 'pointer', font, color: INK, ...surface } as Partial<CSSStyleDeclaration>);
    // straight from the click: Safari starts an immersive session only inside the gesture
    b.addEventListener('click', () => {
      const span = b.querySelector('span');
      const label = span?.textContent ?? '';
      if (span) span.textContent = 'Preparing 3D model…';
      b.disabled = true;
      void Promise.resolve(xr.enter()).finally(() => { if (span) span.textContent = label; b.disabled = false; });
    });
    box.prepend(b);
    void xr.available().then((ok) => { if (ok && b.isConnected) b.style.display = 'flex'; }).catch(() => {});
  }

  // a quiet hint over the controls until the map has been turned once (then never again)
  const SEEN = 'doors.turned';
  let seen = false;
  try { seen = localStorage.getItem(SEEN) === '1'; } catch { /* storage off: show it */ }
  const touch = typeof window !== 'undefined' && (navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches);
  const safari = typeof window !== 'undefined' && 'GestureEvent' in window;
  const hint = document.createElement('div');
  hint.textContent = touch ? 'Twist to rotate' : safari ? 'Drag to move · twist two fingers to rotate' : 'Drag to move · right-drag or ⌥-drag to rotate';
  // on a touch screen it sits beside the controls, not over the map (where it covered the You pill);
  // where there is no room beside them (a phone, or the headset button), it sits just above them
  const place = () => {
    const room = box.getBoundingClientRect().left;
    const beside = touch && room > hint.offsetWidth + 16;
    Object.assign(hint.style, beside ? { right: 'calc(100% + 8px)', top: '50%', bottom: 'auto', transform: 'translateY(-50%)' } : { right: '2px', top: 'auto', bottom: 'calc(100% + 8px)', transform: 'none' });
  };
  Object.assign(hint.style, { position: 'absolute', right: '2px', bottom: 'calc(100% + 8px)', whiteSpace: 'nowrap', pointerEvents: 'none', font: '500 11.5px/1 Inter, system-ui, sans-serif', color: MUTED, padding: '6px 10px', borderRadius: '999px', background: 'rgba(255,255,255,0.86)', boxShadow: '0 1px 2px rgba(20,20,30,0.06), inset 0 0 0 1px rgba(20,20,30,0.06)', opacity: seen ? '0' : '1', transition: 'opacity 0.6s' } as Partial<CSSStyleDeclaration>);
  if (!seen) {
    box.appendChild(hint);
    requestAnimationFrame(place);
    window.addEventListener('resize', place);
    // on a phone it would sit over the map for good: it says its piece and goes
    if (window.innerWidth < 520) setTimeout(() => { hint.style.opacity = '0'; }, 8000);
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 't' && e.key !== 'T') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (box.style.visibility === 'hidden') return;
    on.mode(b2.getAttribute('aria-checked') === 'true' ? '3d' : '2d');
  };
  window.addEventListener('keydown', onKey);

  return {
    setMode(m) {
      for (const [b, k] of [[b2, '2d'], [b3, '3d']] as const) {
        const sel = m === k;
        b.setAttribute('aria-checked', String(sel));
        b.style.background = sel ? INK : 'transparent';
        b.style.color = sel ? '#fff' : MUTED;
      }
    },
    setBearing(rad) {
      needle.style.transform = `rotate(${((rad * 180) / Math.PI).toFixed(1)}deg)`;
    },
    setBottom(px) {
      const v = `${Math.round(px)}px`;
      if (box.style.bottom !== v) box.style.bottom = v;
    },
    setRight(px) {
      const v = `${Math.round(px)}px`;
      if (box.style.right !== v) box.style.right = v;
    },
    setVisible(v) {
      box.style.opacity = v ? '1' : '0';
      box.style.visibility = v ? 'visible' : 'hidden';
    },
    turned() {
      if (seen) return;
      seen = true;
      try { localStorage.setItem(SEEN, '1'); } catch { /* fine */ }
      hint.style.opacity = '0';
      setTimeout(() => hint.remove(), 700);
    },
    dispose() {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', place);
      box.remove();
    },
  };
}
