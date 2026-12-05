'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { clock } from '@/state/clock';
import { eventTime } from '@/state/graph';

const DAY = 86400e3;

export function Scrubber() {
  const graph = useRooms((s) => s.graph);
  const index = useRooms((s) => s.index);
  useRooms((s) => s.revealVersion);
  const revealed = useRooms.getState().revealed;
  const cursor = useRooms((s) => s.timeCursor);
  const setTime = useRooms((s) => s.setTime);
  const select = useRooms((s) => s.select);
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const events = useMemo(() => {
    if (!graph) return [];
    return Object.values(graph.events)
      .filter((e) => revealed.has(e.id) && Number.isFinite(eventTime(graph, e.id)))
      .map((e) => ({ e, t: eventTime(graph, e.id), n: index?.attendees.get(e.id)?.size ?? 0, mine: !!index?.attended.get(graph.meId)?.has(e.id) }))
      .sort((a, b) => a.t - b.t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, index, revealed.size]);

  const now = Date.now();
  const [t0, t1] = useMemo(() => {
    const lo = events.length ? Math.min(events[0].t, now - 365 * DAY) : now - 2 * 365 * DAY;
    const hi = Math.max(now + 45 * DAY, events.length ? events[events.length - 1].t + 30 * DAY : 0);
    return [lo - 30 * DAY, hi];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events.length ? events[0].t : 0, events.length ? events[events.length - 1].t : 0]);
  const H = 60, pad = 6;
  const x = (t: number) => pad + ((t - t0) / (t1 - t0)) * (w - pad * 2);
  const tOf = (px: number) => t0 + ((px - pad) / (w - pad * 2)) * (t1 - t0);

  // density: a soft kernel per event, weighted by how many people were there
  const density = useMemo(() => {
    const N = 120;
    const ys = new Array(N + 1).fill(0);
    const bw = (t1 - t0) / 26;
    for (const { t, n } of events) for (let i = 0; i <= N; i++) {
      const tt = t0 + (i / N) * (t1 - t0);
      ys[i] += Math.exp(-(((tt - t) / bw) ** 2)) * (1 + Math.sqrt(n));
    }
    const max = Math.max(1, ...ys);
    let d = `M ${pad} ${H - 14}`;
    for (let i = 0; i <= N; i++) d += ` L ${(pad + (i / N) * (w - pad * 2)).toFixed(1)} ${(H - 14 - (ys[i] / max) * 22).toFixed(1)}`;
    return d + ` L ${w - pad} ${H - 14} Z`;
  }, [events, t0, t1, w]);

  const years = useMemo(() => {
    const out: number[] = [];
    for (let y = new Date(t0).getFullYear() + 1; Date.UTC(y, 0, 1) < t1; y++) out.push(y);
    return out;
  }, [t0, t1]);

  const onDown = (e: React.PointerEvent) => {
    const el = ref.current!;
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const set = (cx: number) => {
      const t = Math.min(now, Math.max(t0, tOf(cx - r.left)));
      setTime(now - t < 5 * DAY ? null : t);
    };
    set(e.clientX);
    const move = (m: PointerEvent) => set(m.clientX);
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  const cx = cursor == null ? x(now) : x(cursor);
  return (
    <>
      <div className="scrub" ref={ref} onPointerDown={onDown} onDoubleClick={() => setTime(null)}>
        <svg>
          <defs>
            <linearGradient id="densityFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="rgb(212,85,42)" stopOpacity="0.22" />
              <stop offset="1" stopColor="rgb(212,85,42)" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <path className="density" d={density} />
          <line className="axis" x1={pad} x2={w - pad} y1={H - 14} y2={H - 14} />
          {years.map((y) => (
            <text key={y} className="yr" x={x(Date.UTC(y, 0, 1))} y={H - 2} textAnchor="middle">{y}</text>
          ))}
          {events.map(({ e, t, n, mine }) => (
            <g key={e.id} className={`tick ${t > now ? 'upcoming' : ''} ${cursor != null && t > cursor ? 'after' : ''}`} style={{ cursor: 'pointer' }} onPointerDown={(ev) => { ev.stopPropagation(); select({ kind: 'event', id: e.id }); }}>
              <title>{e.name}</title>
              <line x1={x(t)} x2={x(t)} y1={H - 14} y2={H - 22 - Math.min(14, Math.sqrt(n) * 3)} stroke="rgba(212,85,42,0.5)" strokeWidth="1.2" />
              <circle cx={x(t)} cy={H - 24 - Math.min(14, Math.sqrt(n) * 3)} r={mine ? 4.2 : 3.2} />
            </g>
          ))}
          <line className="cursor" x1={cx} x2={cx} y1={10} y2={H - 14} opacity={cursor == null ? 0.25 : 1} />
          {cursor != null && <circle className="handle" cx={cx} cy={H - 14} r={5} />}
        </svg>
      </div>
      <span className="scrub-date">{cursor == null ? 'Now' : new Date(cursor).toLocaleDateString('en-CA', { month: 'short', year: 'numeric' })}</span>
      <button className="btn" onClick={() => replay(t0, setTime)}>Replay</button>
    </>
  );
}

let stopReplay: (() => void) | null = null;
function replay(t0: number, setTime: (t: number | null) => void) {
  stopReplay?.();
  const start = clock.now, dur = 9, end = Date.now();
  stopReplay = clock.onTick(() => {
    const k = Math.min(1, (clock.now - start) / dur);
    const e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
    setTime(k >= 1 ? null : t0 + (end - t0) * e);
    if (k >= 1) { stopReplay?.(); stopReplay = null; }
  });
}
