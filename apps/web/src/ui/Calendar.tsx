'use client';
/** The city calendar: a month grid, filter chips and a search, over an agenda for the chosen day or
 *  week. The same events as the map layer; picking one flies the map there and opens its card. */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { timeOf, useCity, type CityEvent } from '@/state/city';
import { world } from '@/world/instance';

const DAY = 864e5;
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const startOfDay = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d; };
const startOfWeek = (d: Date) => { const s = startOfDay(d.getTime()); s.setDate(s.getDate() - ((s.getDay() + 6) % 7)); return s; };

/** the data's own tags (plus "Mine"), in the order people look for them */
type Filter = string;
const CHIPS: [Filter, string][] = [['hackathon', 'Hackathons'], ['meetup', 'Meetups'], ['ai', 'AI'], ['startup', 'Startup'], ['student', 'Student'], ['data', 'Data'], ['design', 'Design'], ['web3', 'Web3'], ['security', 'Security'], ['robotics', 'Robotics'], ['mine', 'Mine']];

export function Calendar() {
  const on = useCity((s) => s.calendar);
  const setCalendar = useCity((s) => s.setCalendar);
  const all = useCity((s) => s.events);
  const status = useCity((s) => s.status);
  const openEvent = useCity((s) => s.openEvent);
  const openId = useCity((s) => s.open?.id ?? null);
  const search = useCity((s) => s.search);
  const [month, setMonth] = useState(() => { const d = startOfDay(Date.now()); d.setDate(1); return d; });
  const [sel, setSel] = useState<{ day: Date; week: boolean }>(() => ({ day: startOfDay(Date.now()), week: true }));
  const [filters, setFilters] = useState<Set<Filter>>(new Set());
  const [q, setQ] = useState('');
  const [found, setFound] = useState<CityEvent[] | null>(null);
  const [searching, setSearching] = useState(false);

  // the search goes to the server (`q`), debounced; the grid and agenda then show only matches
  useEffect(() => {
    if (!q.trim()) { setFound(null); setSearching(false); return; }
    setSearching(true);
    const t = setTimeout(async () => { const r = await search(q); setFound(r); setSearching(false); }, 280);
    return () => clearTimeout(t);
  }, [q, search]);

  useEffect(() => {
    if (!on) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !useCity.getState().open && !(e.target instanceof HTMLInputElement && e.target.value)) setCalendar(false); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [on, setCalendar]);

  const events = useMemo(() => {
    const base = found ?? all;
    if (!filters.size) return base;
    return base.filter((e) => (filters.has('mine') && e.mine) || e.tags.some((t) => filters.has(t)));
  }, [all, found, filters]);

  const byDay = useMemo(() => {
    const m = new Map<string, CityEvent[]>();
    for (const e of events) { const k = dayKey(new Date(e.startsAt)); (m.get(k) ?? m.set(k, []).get(k)!).push(e); }
    return m;
  }, [events]);

  const cells = useMemo(() => {
    const first = startOfWeek(month);
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(first); d.setDate(first.getDate() + i); return d; });
  }, [month]);

  const agenda = useMemo(() => {
    // a search lists every match, whatever the day: what is coming up first (soonest first), then
    // what has passed (most recent first)
    if (found) {
      const now = Date.now();
      const end = (e: CityEvent) => (e.endsAt ? Date.parse(e.endsAt) : Date.parse(e.startsAt) + DAY);
      const up = events.filter((e) => end(e) >= now).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
      const past = events.filter((e) => end(e) < now).sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt));
      return [...up, ...past];
    }
    const from = sel.week ? startOfWeek(sel.day) : sel.day;
    const to = from.getTime() + (sel.week ? 7 : 1) * DAY;
    return events.filter((e) => { const t = Date.parse(e.startsAt); return t >= from.getTime() && t < to; });
  }, [events, sel, found]);

  const today = dayKey(new Date());
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => { listRef.current?.scrollTo({ top: 0 }); }, [sel, filters, found]);
  const shiftMonth = (d: number) => setMonth((m) => { const n = new Date(m); n.setMonth(m.getMonth() + d); return n; });
  const pick = (e: CityEvent) => { openEvent(e); world()?.flyToCity(e.id, undefined, e); };
  const toggle = (f: Filter) => setFilters((s) => { const n = new Set(s); if (n.has(f)) n.delete(f); else n.add(f); return n; });
  const rangeLabel = found ? `${agenda.length} match${agenda.length === 1 ? '' : 'es'}` : sel.week
    ? `Week of ${startOfWeek(sel.day).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}`
    : sel.day.toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric' });

  return (
    <div className={`cal glass glass-strong ${on ? '' : 'off'}`} aria-hidden={!on}>
      <div className="cal-hd">
        <div className="title">Toronto events</div>
        <button type="button" className="x" aria-label="Close calendar" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); setCalendar(false); }}>
          <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
      </div>
      <div className="cal-search">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><circle cx="7" cy="7" r="4.6" stroke="currentColor" strokeWidth="1.5" /><path d="m10.5 10.5 3.2 3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search events, venues, hosts" aria-label="Search events" />
        {searching && <i className="spin" />}
      </div>
      <div className="cal-chips">
        {CHIPS.map(([f, label]) => <button key={f} className={`fchip ${filters.has(f) ? 'on' : ''}`} aria-pressed={filters.has(f)} onClick={() => toggle(f)}>{label}</button>)}
      </div>
      <div className="cal-mo">
        <button className="btn xs ghost" aria-label="Previous month" onClick={() => shiftMonth(-1)}>‹</button>
        <b>{month.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' })}</b>
        <button className="btn xs ghost" aria-label="Next month" onClick={() => shiftMonth(1)}>›</button>
      </div>
      <div className="cal-grid" role="grid">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <span key={i} className="dow">{d}</span>)}
        {cells.map((d) => {
          const k = dayKey(d);
          const n = byDay.get(k)?.length ?? 0;
          const inMonth = d.getMonth() === month.getMonth();
          const inSel = sel.week ? startOfWeek(d).getTime() === startOfWeek(sel.day).getTime() : k === dayKey(sel.day);
          return (
            <button key={k} className={`day ${inMonth ? '' : 'out'} ${k === today ? 'today' : ''} ${inSel ? 'sel' : ''} ${d.getTime() > Date.now() ? 'up' : ''}`} onClick={() => setSel({ day: d, week: false })} onDoubleClick={() => setSel({ day: d, week: true })} title={n ? `${n} event${n === 1 ? '' : 's'}` : undefined}>
              {d.getDate()}
              {n > 0 && <i className="dn">{n > 99 ? '99+' : n}</i>}
            </button>
          );
        })}
      </div>
      <div className="cal-ag-hd">
        <b>{rangeLabel}</b>
        <span className={`seg ${found ? 'hide' : ''}`}>
          <button className={sel.week ? '' : 'on'} onClick={() => setSel((s) => ({ ...s, week: false }))}>Day</button>
          <button className={sel.week ? 'on' : ''} onClick={() => setSel((s) => ({ ...s, week: true }))}>Week</button>
        </span>
      </div>
      <div className="cal-list" ref={listRef}>
        {status === 'loading' && [0, 1, 2, 3].map((i) => <div key={i} className="ag skel-row"><span className="skel" /><span className="skel" /></div>)}
        {status === 'error' && <div className="cal-empty">The event list could not be loaded. <button className="lnk" onClick={() => void useCity.getState().load(true)}>Try again</button></div>}
        {status === 'ready' && agenda.length === 0 && (
          <div className="cal-empty">{found ? `Nothing matches “${q.trim()}”.` : all.length ? `No events ${sel.week ? 'this week' : 'that day'}${filters.size ? ' with these filters' : ''}.` : 'No city events yet.'}</div>
        )}
        {status === 'ready' && agenda.map((e, i) => {
          const s = new Date(e.startsAt);
          const past = (e.endsAt ? Date.parse(e.endsAt) : Date.parse(e.startsAt) + DAY) < Date.now();
          const prevPast = i > 0 && (agenda[i - 1].endsAt ? Date.parse(agenda[i - 1].endsAt!) : Date.parse(agenda[i - 1].startsAt) + DAY) < Date.now();
          // the year only when it is not this one
          const otherYear = s.getFullYear() !== new Date().getFullYear();
          return (
            <Fragment key={e.id}>
              {found && past && !prevPast && <div className="ag-div" role="separator">Past</div>}
              <button className={`ag ${past ? 'past' : ''} ${openId === e.id ? 'on' : ''} ${e.mine ? 'mine' : ''}`} onClick={() => pick(e)}>
                <span className="ag-t"><b>{found ? s.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) : sel.week ? s.toLocaleDateString('en-CA', { weekday: 'short', day: 'numeric' }) : ''}</b>{found && otherYear ? s.getFullYear() : timeOf(e)}</span>
                <span className="ag-bd"><b>{e.name}</b><small>{e.placeName ?? 'Venue to be announced'}{e.area ? ` · ${e.area}` : ''}{e.attendeeCount != null ? ` · ${e.attendeeCount} ${e.countLabel ?? 'going'}` : ''}{e.postCount > 0 ? ` · ${e.postCount} posts` : ''}</small></span>
              </button>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
