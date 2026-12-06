'use client';
/**
 * On a phone the companion is a bottom sheet over the map. Its handle drags it between three heights
 * (a peek, half the screen, nearly full); a tap toggles half and full. Arrow keys move it too.
 * The handle is hidden on wider screens, where the companion is the left panel.
 */
import { useEffect, useRef } from 'react';

const SNAPS = () => {
  const h = window.innerHeight;
  return [148, Math.round(h * 0.5), h - 72];
};

export function SheetHandle() {
  const btn = useRef<HTMLButtonElement>(null);
  const at = useRef(1);
  const set = (px: number, animate = true) => {
    const sheet = btn.current?.parentElement;
    if (!sheet) return;
    sheet.style.transition = animate ? '' : 'none';
    // on the root, so the dock (and the map's controls, which stand above the dock) sit just above the sheet
    document.documentElement.style.setProperty('--sheet-h', `${Math.round(px)}px`);
    document.documentElement.classList.toggle('sheet-dragging', !animate);
  };
  const snap = (i: number) => { at.current = Math.max(0, Math.min(2, i)); set(SNAPS()[at.current]); btn.current?.setAttribute('aria-valuenow', String(at.current)); };
  useEffect(() => {
    const fit = () => { if (window.innerWidth <= 700) snap(at.current); };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  const onDown = (e: React.PointerEvent) => {
    const sheet = btn.current?.parentElement;
    if (!sheet) return;
    const y0 = e.clientY, h0 = sheet.getBoundingClientRect().height;
    let moved = false;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dy = y0 - ev.clientY;
      if (Math.abs(dy) > 4) moved = true;
      const s = SNAPS();
      set(Math.max(s[0] - 40, Math.min(s[2] + 20, h0 + dy)), false);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!moved) { snap(at.current === 2 ? 1 : 2); return; }
      const h = h0 + (y0 - ev.clientY), s = SNAPS();
      let best = 0;
      for (let i = 1; i < s.length; i++) if (Math.abs(s[i] - h) < Math.abs(s[best] - h)) best = i;
      snap(best);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <button ref={btn} type="button" className="cp-handle" aria-label="Resize the panel" role="slider" aria-valuemin={0} aria-valuemax={2} aria-valuenow={1}
      onPointerDown={onDown}
      onClick={(e) => e.preventDefault()}
      onKeyDown={(e) => { if (e.key === 'ArrowUp') { e.preventDefault(); snap(at.current + 1); } if (e.key === 'ArrowDown') { e.preventDefault(); snap(at.current - 1); } if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); snap(at.current === 2 ? 1 : 2); } }}>
      <i />
    </button>
  );
}
