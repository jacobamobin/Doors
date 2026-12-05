'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { clock } from '@/state/clock';
import { eventTime } from '@/state/graph';
import { inLayer, useCity } from '@/state/city';

const DAY = 86400e3;

export function Scrubber() {
  const graph = useRooms((s) => s.graph);
  const index = useRooms((s) => s.index);
  useRooms((s) => s.revealVersion);
  const revealed = useRooms.getState().revealed;
  const cursor = useRooms((s) => s.timeCursor);
  const setTime = useRooms((s) => s.setTime);
  const select = useRooms((s) => s.select);
  // with the city layer on, the scrubber also reaches forward to what is coming up
  const cityOn = useCity((s) => s.on);
  const allCity = useCity((s) => s.events);
  const filter = useCity((s) => s.filter);
  const cityEvents = useMemo(() => allCity.filter((e) => inLayer(e, filter)), [allCity, filter]);
  // the year range the city's events span (2023 to 2027 as the data grows), for the scrubber's reach
  const citySpan = useMemo(() => {
    if (!cityOn || !cityEvents.length) return null;
    let lo = Infinity, hi = -Infinity;
    for (const e of cityEvents) { const t = Date.parse(e.startsAt); if (t < lo) lo = t; if (t > hi) hi = t; }
    return [Math.max(lo, Date.UTC(2023, 0, 1)), Math.min(hi, Date.UTC(2027, 11, 31))] as const;
  }, [cityOn, cityEvents]);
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
    const lo = Math.min(events.length ? Math.min(events[0].t, now - 365 * DAY) : now - 2 * 365 * DAY, citySpan ? citySpan[0] : Infinity);
    const hi = Math.max(now + (cityOn ? 120 : 45) * DAY, events.length ? events[events.length - 1].t + 30 * DAY : 0, citySpan ? citySpan[1] + 30 * DAY : 0);
    // snap to quarters so the range (and the year labels) only moves when it really must
    const q = (t: number, up: boolean) => { const d = new Date(t); const m = Math.floor(d.getUTCMonth() / 3) * 3 + (up ? 3 : 0); return Date.UTC(d.getUTCFullYear(), m, 1); };
    return [q(lo - 30 * DAY, false), q(hi, true)];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events.length ? events[0].t : 0, events.length ? events[events.length - 1].t : 0, cityOn, citySpan?.[0], citySpan?.[1]]);
  const H = 60, pad = 6, B = H - 18; // B: the axis; year labels sit below it, clear of the curve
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
    let d = `M ${pad} ${B}`;
    for (let i = 0; i <= N; i++) d += ` L ${(pad + (i / N) * (w - pad * 2)).toFixed(1)} ${(B - (ys[i] / max) * 20).toFixed(1)}`;
    return d + ` L ${w - pad} ${B} Z`;
  }, [events, t0, t1, w]);

  // the city's events as a second, quieter curve (only with the layer on)
  const cityDensity = useMemo(() => {
    if (!cityOn || !cityEvents.length) return null;
    const N = 160;
    const ys = new Array(N + 1).fill(0);
    const span = (t1 - t0) / N;
    for (const e of cityEvents) {
      const i = Math.round((Date.parse(e.startsAt) - t0) / span);
      if (i >= 0 && i <= N) ys[i]++;
    }
    const sm = ys.map((_, i) => (ys[i - 2] ?? 0) * 0.1 + (ys[i - 1] ?? 0) * 0.2 + ys[i] * 0.4 + (ys[i + 1] ?? 0) * 0.2 + (ys[i + 2] ?? 0) * 0.1);
    const max = Math.max(1, ...sm);
    let d = `M ${pad} ${B}`;
    for (let i = 0; i <= N; i++) d += ` L ${(pad + (i / N) * (w - pad * 2)).toFixed(1)} ${(B - (sm[i] / max) * 14).toFixed(1)}`;
    return d + ` L ${w - pad} ${B} Z`;
  }, [cityOn, cityEvents, t0, t1, w]);

  const years = useMemo(() => {
    const out: number[] = [];
    for (let y = new Date(t0).getFullYear() + 1; Date.UTC(y, 0, 1) < t1; y++) out.push(y);
    return out;
  }, [t0, t1]);

  // The scrubber owns its pointer: a press anywhere (a tick included) captures it, and dragging always
  // scrubs. A press on a tick that does not move is a click and opens that event.
  const onDown = (e: React.PointerEvent, tick?: string) => {
    e.preventDefault();
    e.stopPropagation();
    const el = ref.current!;
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const x0 = e.clientX;
    let dragged = !tick;
    const set = (cx: number) => {
      const t = Math.min(cityOn ? t1 : now, Math.max(t0, tOf(cx - r.left)));
      setTime(Math.abs(now - t) < 5 * DAY ? null : t);
    };
    if (!tick) set(e.clientX);
    const move = (m: PointerEvent) => {
      if (!dragged && Math.abs(m.clientX - x0) < 4) return;
      dragged = true;
      set(m.clientX);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (tick && !dragged) select({ kind: 'event', id: tick });
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const cx = cursor == null ? x(now) : x(cursor);
  return (
    <>
      <div className="scrub" ref={ref} onPointerDown={onDown} onDoubleClick={() => { stopReplay?.(); stopReplay = null; setTime(null); }}>
        <svg>
          <defs>
            <linearGradient id="densityFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="rgb(212,85,42)" stopOpacity="0.22" />
              <stop offset="1" stopColor="rgb(212,85,42)" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          {cityDensity && <path className="density city" d={cityDensity} />}
          <path className="density" d={density} />
          <line className="axis" x1={pad} x2={w - pad} y1={B} y2={B} />
          {years.filter((y) => x(Date.UTC(y, 0, 1)) > 22 && x(Date.UTC(y, 0, 1)) < w - 22).map((y) => (
            <text key={y} className="yr" x={x(Date.UTC(y, 0, 1))} y={H - 4} textAnchor="middle">{y}</text>
          ))}
          {events.map(({ e, t, n, mine }) => (
            <g key={e.id} className={`tick ${t > now ? 'upcoming' : ''} ${cursor != null && t > cursor ? 'after' : ''}`} style={{ cursor: 'pointer' }} onPointerDown={(ev) => onDown(ev, e.id)}>
              <title>{e.name}</title>
              <line x1={x(t)} x2={x(t)} y1={B} y2={B - 8 - Math.min(14, Math.sqrt(n) * 3)} stroke="rgba(212,85,42,0.5)" strokeWidth="1.2" />
              <circle cx={x(t)} cy={B - 10 - Math.min(14, Math.sqrt(n) * 3)} r={mine ? 4.2 : 3.2} />
            </g>
          ))}
          <line className="cursor" x1={cx} x2={cx} y1={10} y2={B} opacity={cursor == null ? 0.25 : 1} />
          {cursor != null && <circle className="handle" cx={cx} cy={B} r={5} />}
        </svg>
      </div>
      <button type="button" className="scrub-date" onPointerDown={(e) => e.stopPropagation()} onClick={() => { stopReplay?.(); stopReplay = null; setTime(null); }} title={cursor == null ? 'Showing now' : 'Back to now'} aria-label={cursor == null ? 'Showing now' : 'Back to now'}>{cursor == null ? 'Now' : new Date(cursor).toLocaleDateString('en-CA', { month: 'short', year: 'numeric' })}</button>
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
