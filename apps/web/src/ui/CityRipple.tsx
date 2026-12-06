'use client';
/**
 * One soft ground wave across the city at the start of a run: a single thin orange ring, flattened onto the
 * ground, expanding from your face for about 2.5 s while the first people pop in. It plays once per fresh run
 * (a pick on this page, after the launch sequence has handed over to the map; in dev, `?replay=1`), never on a
 * plain reload, never loops, and is skipped under reduced motion. It is one HTML element animated on the
 * compositor (transform and opacity only), so the map's on-demand renderer is never woken for it and nothing
 * is left running once it ends.
 */
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { world } from '@/world/instance';

const WAVE_MS = 2600;
const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const replayOn = () => process.env.NODE_ENV !== 'production' && typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('replay');

/** where your face is on screen now, or null while it is off screen */
function youOnScreen(): { x: number; y: number } | null {
  const g = useRooms.getState().graph;
  if (!g) return null;
  try {
    const at = world()?.screenOf({ kind: 'person', id: g.meId }) ?? null;
    return at && at.x > 0 && at.y > 0 && at.x < innerWidth && at.y < innerHeight ? at : null;
  } catch { return null; }
}

export function CityRipple() {
  const phase = useRooms((s) => s.phase);
  const pickedAt = useRooms((s) => s.pickedAt);
  const played = useRef(false);
  const [wave, setWave] = useState<{ x: number; y: number; key: number } | null>(null);

  useEffect(() => {
    if (phase !== 'ready' || played.current || reduced()) return;
    if (pickedAt == null && !replayOn()) return; // a reload of an old world: no wave
    played.current = true;
    // wait for the launch sequence to hand over (its cover gone) and for your face to be on screen
    let tries = 0;
    const id = setInterval(() => {
      tries++;
      if (tries > 100) { clearInterval(id); return; } // 20 s without a map: skip it
      if (document.documentElement.classList.contains('launching')) return;
      const at = youOnScreen();
      if (!at) return;
      clearInterval(id);
      setWave({ x: at.x, y: at.y, key: Date.now() });
    }, 200);
    return () => clearInterval(id);
  }, [phase, pickedAt]);

  useEffect(() => {
    if (!wave) return;
    const t = setTimeout(() => setWave(null), WAVE_MS + 100);
    return () => clearTimeout(t);
  }, [wave]);

  if (!wave) return null;
  return <div key={wave.key} className="city-wave" style={{ left: wave.x, top: wave.y, ['--wave-ms' as string]: `${WAVE_MS}ms` }} aria-hidden><i /></div>;
}
