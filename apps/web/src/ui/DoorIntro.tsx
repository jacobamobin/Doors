'use client';
/**
 * The opening: a dark hall of numbered doors; one opens onto warm light and the view passes through it
 * into the map. Under 3 s, any key or click skips it, and the name field underneath is focused from
 * the first frame (keys typed during it land there). Reduced motion or a resumed session: no intro.
 *
 * DoorPass reuses the motif when you pick your profile: a doorway of light opens onto your map.
 */
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';

const DOORS = 7;
const LIT = 3; // Door 004

function reduced() {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

export function DoorIntro() {
  const [state, setState] = useState<'play' | 'out' | 'done'>(() =>
    reduced() || new URLSearchParams(window.location.search).has('s') ? 'done' : 'play');
  useEffect(() => {
    if (state === 'done') return;
    const out = setTimeout(() => setState('out'), 2150);
    const end = setTimeout(() => setState('done'), 2700);
    const skip = () => setState((s) => (s === 'play' ? 'out' : s));
    window.addEventListener('keydown', skip, true);
    window.addEventListener('pointerdown', skip, true);
    return () => { clearTimeout(out); clearTimeout(end); window.removeEventListener('keydown', skip, true); window.removeEventListener('pointerdown', skip, true); };
  }, [state === 'done']); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (state !== 'out') return;
    const t = setTimeout(() => setState('done'), 520);
    return () => clearTimeout(t);
  }, [state]);
  if (state === 'done') return null;
  return (
    <div className={`dh ${state}`} aria-hidden>
      <div className="dh-stage">
        <div className="dh-row">
          {Array.from({ length: DOORS }, (_, i) => (
            <div key={i} className={`dh-door ${i === LIT ? 'lit' : ''}`} style={{ '--d': Math.abs(i - LIT) } as React.CSSProperties}>
              <span className="dh-no">{String(i + 1).padStart(3, '0')}</span>
              <span className="dh-frame">
                {i === LIT && <span className="dh-light" />}
                <span className="dh-leaf"><i /></span>
              </span>
            </div>
          ))}
        </div>
        <div className="dh-floor"><span className="dh-spill" /></div>
      </div>
      <p className="dh-line">This is your companion. It opens doors.</p>
    </div>
  );
}

/** A doorway of light that opens onto the map when you pick yourself. */
export function DoorPass() {
  const phase = useRooms((s) => s.phase);
  const prev = useRef(phase);
  const [on, setOn] = useState(0);
  useEffect(() => {
    if (prev.current === 'candidates' && phase === 'building' && !reduced()) setOn((n) => n + 1);
    prev.current = phase;
  }, [phase]);
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => setOn(0), 1100);
    return () => clearTimeout(t);
  }, [on]);
  if (!on) return null;
  return <div className="dpass" key={on} aria-hidden><span /></div>;
}
