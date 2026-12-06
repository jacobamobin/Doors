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
  dispose(): void;
}

const INK = '#26262c', MUTED = '#6b6a70', ACCENT = '#d4552a';
const font = '600 12px/1 Inter, system-ui, sans-serif';
const surface = { background: 'rgba(255,255,255,0.96)', boxShadow: '0 1px 2px rgba(20,20,30,0.08), 0 4px 14px rgba(20,20,30,0.08), inset 0 0 0 1px rgba(20,20,30,0.07)' };

export function mountMapControls(host: HTMLElement, on: { mode(m: ViewMode): void; north(): void; home(): void }): MapControlsUi {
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
    Object.assign(b.style, { width: '34px', height: '34px', borderRadius: '999px', border: 'none', display: 'grid', placeItems: 'center', cursor: 'pointer', color: INK, padding: '0', ...surface } as Partial<CSSStyleDeclaration>);
    b.addEventListener('click', cb);
    return b;
  };
  const home = round('Back to the default view', '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M2.5 7.2 8 2.8l5.5 4.4V13a.6.6 0 0 1-.6.6H9.6V10H6.4v3.6H3.1a.6.6 0 0 1-.6-.6z"/></svg>', on.home);
  const compass = round('North up', '<svg width="16" height="16" viewBox="0 0 16 16"><g class="n"><path d="M8 1.8 10.4 8H5.6z" fill="' + ACCENT + '"/><path d="M8 14.2 5.6 8h4.8z" fill="#c9c6c1"/></g></svg>', on.north);
  const needle = compass.querySelector('g') as SVGGElement;
  needle.style.transformOrigin = '8px 8px';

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
    Object.assign(b.style, { height: '28px', minWidth: '38px', padding: '0 10px', borderRadius: '999px', border: 'none', cursor: 'pointer', font, letterSpacing: '0.02em', transition: 'background 0.2s, color 0.2s', background: 'transparent', color: MUTED } as Partial<CSSStyleDeclaration>);
    b.addEventListener('click', () => on.mode(m));
    return b;
  };
  const b2 = seg('2d'), b3 = seg('3d');
  pill.append(b2, b3);
  box.append(home, compass, pill);
  host.appendChild(box);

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
    dispose() {
      window.removeEventListener('keydown', onKey);
      box.remove();
    },
  };
}
