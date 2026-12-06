'use client';
/**
 * The companion: the one surface you talk to. It speaks first (a lead line and the doors it can open),
 * holds the agenda and StreetPass, and the answer to whatever you ask replaces the briefing in place.
 */
import { afterChunk } from '@/state/chunk';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { inLayer, timeOf, useCity, type CityEvent } from '@/state/city';
import { isToday, useStreetPass } from '@/state/streetpass';
import { isDemo, isFixture } from '@/state/api';
import { world } from '@/world/instance';
import { AnswerPanel } from './AnswerPanel';
import { AskBar } from './AskBar';
import { Elapsed } from './Panels';
import { useSwarm } from './swarm/data';
import { AgentsPill, COLLAPSE_MS } from './swarm/Swarm';
import { SwarmDock, SwarmStage } from './swarm/Stage';
import { BuildPanel } from './swarm/BuildPanel';
import { SheetHandle } from './Sheet';
import { PersonView } from './PersonView';
import { usePersonView } from '@/state/person';
import { StreetPassPanel } from './StreetPass';
import { turnLocationOn } from './location';
import { briefingSig, buildBriefing, fetchBriefing, type BriefDoor, type Briefing } from './briefing';
import { computeDoor } from '@rooms/core/src/graph';
import { Avatar } from './Avatar';
import { SiteLogo } from './SiteLogo';
import { hostname as hostOfUrl } from './url';
import type { Swarm } from './swarm/data';

const TIER_LABEL: Record<BriefDoor['tier'], string> = { known: 'You know', oneHop: 'One hop', outside: 'Outside' };

/** The mark: a doorway with light in it. */
export function DoorMark({ size = 16 }: { size?: number }) {
  return (
    <svg className="door-mark" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="3.5" y="1.75" width="9" height="12.5" rx="1" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5.5 3.75h5v10.5h-5z" fill="var(--accent)" />
      <circle cx="9.1" cy="9" r="0.75" fill="currentColor" />
    </svg>
  );
}

/** The server's briefing for this session, or one built here from the graph (the server gets 2.5 s). */
/** how long the companion waits for the server's briefing before building one from the graph */
export const BRIEFING_POLL_MS = 700;
/** consecutive failures (not "still building") before the briefing is built here from the graph */
const BRIEFING_MAX_FAILS = 5;

/**
 * The server's briefing for this session. Until one is ready (the server says `{ ready: false }` while the
 * session builds) it is polled every BRIEFING_POLL_MS and the panel shows "Finding your doors"; only an
 * endpoint that keeps failing (or a fixture with no session) gets the one built here from the graph.
 * Once shown, it is looked at once more when the session settles or its people count changes, and the
 * doors are replaced only if they are different doors. Null while it is still being found.
 */
function useBriefing(settled: boolean, revision: number | null): { brief: Briefing | null; fresh: Set<string> } {
  const phase = useRooms((s) => s.phase);
  const sessionId = useRooms((s) => s.sessionId);
  const graph = useRooms((s) => s.graph);
  const people = graph ? Object.keys(graph.people).length : 0;
  const [got, setGot] = useState<{ sid: string | null; b: Briefing; fresh?: Set<string> } | null>(null);
  const ready = phase === 'ready' && !!graph;
  const sid = isFixture() ? null : sessionId;
  // people a later revision brings fly in on the map; the ones there when the briefing first showed stay put
  const known = useRef<{ sid: string | null; ids: Set<string> } | null>(null);
  useEffect(() => {
    if (!ready || !graph) return;
    const ids = Object.keys(graph.people);
    if (!known.current || known.current.sid !== sid) { known.current = { sid, ids: new Set(ids) }; return; }
    const seen = known.current.ids;
    const added = ids.filter((id) => !seen.has(id));
    if (!added.length) return;
    for (const id of added) seen.add(id);
    try { world()?.addPeople?.(added); } catch { /* the map may not be up */ }
  }, [ready, sid, graph, revision]);
  useEffect(() => {
    if (!ready) return;
    if (got && got.sid === sid) return;
    if (!sid) { setGot({ sid, b: buildBriefing(useRooms.getState().graph!) }); return; }
    let stop = false, fails = 0;
    let t: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      const r = await fetchBriefing(sid);
      if (stop) return;
      if (r && r !== 'pending') return setGot({ sid, b: r });
      fails = r === 'pending' ? 0 : fails + 1;
      const g = useRooms.getState().graph;
      if (fails >= BRIEFING_MAX_FAILS && g) return setGot({ sid, b: buildBriefing(g) });
      t = setTimeout(tick, BRIEFING_POLL_MS);
    };
    void tick();
    return () => { stop = true; if (t) clearTimeout(t); };
  }, [ready, sid]); // eslint-disable-line react-hooks/exhaustive-deps
  // one more look when the session settles or finds more people: new doors replace the old, the same doors stay put
  const shown = got && got.sid === sid && got.b.source === 'server' ? got : null;
  useEffect(() => {
    if (!shown?.sid) return;
    const at = shown;
    let stop = false;
    const t = setTimeout(async () => {
      const r = await fetchBriefing(at.sid!);
      if (stop || !r || r === 'pending' || briefingSig(r) === briefingSig(at.b)) return;
      // the doors already on screen keep their places; new ones join at the end and light up on the map
      const next = new Map(r.doors.map((d) => [d.id, d]));
      const kept = at.b.doors.filter((d) => next.has(d.id)).map((d) => next.get(d.id)!);
      const added = r.doors.filter((d) => !at.b.doors.some((o) => o.id === d.id));
      const refs = added.flatMap((d) => (d.ref ? [d.ref] : []));
      if (refs.length) try { world()?.pulse(refs); } catch { /* not on the map */ }
      setGot({ sid: at.sid, b: { ...r, doors: [...kept, ...added] }, fresh: new Set(added.map((d) => d.id)) });
    }, 900);
    return () => { stop = true; clearTimeout(t); };
  }, [settled, people, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ready || !got || got.sid !== sid) return { brief: null, fresh: EMPTY };
  return { brief: got.b, fresh: got.fresh ?? EMPTY };
}
const EMPTY = new Set<string>();

/** Up to three faces, overlapped, with the count beside them. */
function FaceStack({ ids, n, label }: { ids: string[]; n: number; label: string }) {
  const g = useRooms((s) => s.graph);
  if (!g || !n) return null;
  return (
    <span className="dt-stack" title={`${n} ${label}`} aria-label={`${n} ${label}`}>
      <span className="dt-faces" aria-hidden>{ids.slice(0, 3).map((id) => g.people[id] && <Avatar key={id} name={g.people[id].name} photoUrl={g.people[id].photoUrl} size={20} />)}</span>
      <b className="tnum">{n}</b><small>{label}</small>
    </span>
  );
}

/** The people behind a door, from the map: three small face clusters (event, place, company) or the route (a person). */
function DoorFaces({ d }: { d: BriefDoor }) {
  const g = useRooms((s) => s.graph);
  const tiers = useMemo(() => {
    if (!g || !d.ref || d.ref.kind === 'person') return null;
    try { return computeDoor(g, d.ref); } catch { return null; }
  }, [g, d.ref]);
  if (!g || !d.ref) return null;
  if (d.ref.kind === 'person') {
    const them = g.people[d.ref.id], via = d.via ? g.people[d.via.personId] : null;
    if (!them) return null;
    return (
      <span className="dt-route" aria-hidden>
        <Avatar name={g.people[g.meId]?.name ?? 'You'} photoUrl={g.people[g.meId]?.photoUrl ?? null} size={20} kind="me" />
        {via && <><i /><Avatar name={via.name} photoUrl={via.photoUrl} size={20} kind="known" /></>}
        <i /><Avatar name={them.name} photoUrl={them.photoUrl} size={20} />
      </span>
    );
  }
  if (!tiers) return null;
  const ids = (rows: { personId: string }[]) => rows.map((r) => r.personId);
  return (
    <span className="dt-tiers">
      <FaceStack ids={ids(tiers.known)} n={tiers.known.length} label="you know" />
      <FaceStack ids={ids(tiers.oneHop)} n={tiers.oneHop.length} label="one hop" />
      <FaceStack ids={ids(tiers.outside)} n={tiers.outside.length} label="inside" />
    </span>
  );
}

/** the door's lead in the ring's style: the person's face, an event's site logo, else the door mark */
function DoorLead({ d }: { d: BriefDoor }) {
  const g = useRooms((s) => s.graph);
  const p = g && d.ref?.kind === 'person' ? g.people[d.ref.id] : null;
  if (p) return <span className="dt-lead face" aria-hidden><Avatar name={p.name} photoUrl={p.photoUrl} size={34} /></span>;
  const ev = g && d.ref?.kind === 'event' ? g.events[d.ref.id] : null;
  const h = ev?.url ? hostOfUrl(ev.url) : null;
  if (h) return <span className="dt-lead tile" aria-hidden><SiteLogo site={h} host={h} size={18} className="rt-ic" /></span>;
  return <span className="dt-door" aria-hidden><i /></span>;
}

function DoorTile({ d, n, active, arrived = false, onOpen }: { d: BriefDoor; n: number; active: boolean; arrived?: boolean; onOpen: (d: BriefDoor) => void }) {
  return (
    <button type="button" className={`door-tile t-${d.tier} ${d.kind === 'pass' ? 'k-pass' : ''} ${active ? 'on' : ''} ${arrived ? 'arrived' : ''}`} style={{ animationDelay: `${120 + n * 70}ms` }} onClick={() => onOpen(d)}
      aria-label={`Door ${n + 1}: ${d.title}. ${d.kind === 'pass' ? 'StreetPass' : TIER_LABEL[d.tier]}. ${d.why}${d.action ? `. ${d.action}` : ''}`}>
      {d.kind === 'pass'
        ? <span className="dt-door dt-pass" aria-hidden><svg viewBox="0 0 18 18" fill="none"><circle cx="6" cy="9" r="3.6" stroke="currentColor" strokeWidth="1.5" /><circle cx="12" cy="9" r="3.6" stroke="currentColor" strokeWidth="1.5" /></svg></span>
        : <DoorLead d={d} />}
      <span className="dt-bd" aria-hidden>
        <span className="dt-top"><b className="dt-title">{d.title}</b>{d.when && <span className="dt-when">{d.when}</span>}{d.sample && <span className="sp-tag">sample</span>}</span>
        {d.why && <span className="dt-why one" title={d.why}>{d.why}</span>}
        <DoorFaces d={d} />
        {d.action && <span className="dt-act" title={d.action}><span className="dt-act-t">{d.action}</span><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M3 2l3 3-3 3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /></svg></span>}
      </span>
      <span className="dt-tier" aria-hidden>{d.kind === 'pass' ? 'StreetPass' : TIER_LABEL[d.tier]}</span>
    </button>
  );
}

/** The swarm's totals as small numeral chips (the server's sentence stays as their accessible name). */
function StatChips({ swarm, text }: { swarm: Swarm | null; text: string | null | undefined }) {
  // the server's sentence is the source of truth (a stream-derived swarm can still count stale lanes);
  // the live swarm only fills in when the sentence has no number for that chip
  const said = (k: string) => { const m = text?.match(new RegExp(`([\\d,]+) ${k}\\b`)); return m ? Number(m[1].replace(/,/g, '')) : null; };
  if (!swarm && said('agents') == null) return text ? <p className="cp-stats">{text}</p> : null;
  const t = swarm?.totals;
  const items: [string, number | null, React.ReactNode][] = [
    ['agents', said('agents') ?? t?.agents ?? null, <path key="a" d="M4 13a5 5 0 0 1 10 0M9 8a2.6 2.6 0 1 0 0-5.2A2.6 2.6 0 0 0 9 8z" />],
    ['sources', said('sources') ?? t?.sources ?? null, <path key="p" d="M5 2.5h5.5L13 5v10.5H5zM10.5 2.5V5H13" />],
    ['people', said('people') ?? t?.people ?? null, <path key="u" d="M2.5 14a4 4 0 0 1 8 0M6.5 8.5a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6zM11 9.2a2 2 0 1 0-.3-4M12.2 14H15.5a3.4 3.4 0 0 0-3.4-3.4" />],
    ['events', said('events') ?? t?.events ?? null, <path key="e" d="M3 5h12v10H3zM3 8h12M6 3v3M12 3v3" />],
  ];
  return (
    <ul className="cp-chipstats" aria-label={text ?? undefined}>
      {items.filter(([, v]) => v != null).map(([k, v, ic]) => (
        <li key={k}><svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden>{ic}</svg><b className="tnum">{(v as number).toLocaleString('en-CA')}</b><span>{k}</span></li>
      ))}
    </ul>
  );
}

type AgendaItem = { id: string; title: string; when: string; day: string; where: string | null; reason?: string | null; mine: boolean; on: boolean; open(): void };

const DAY = 864e5;
const dayLabel = (t: number) => {
  const d = new Date(t), today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.floor((d.getTime() - today.getTime()) / DAY);
  return diff <= 0 ? 'Today' : diff === 1 ? 'Tomorrow' : d.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
};

/** The agenda: the server's when it has one, else the city's events (every tech kind, from now on). */
function useAgenda(): { items: AgendaItem[]; status: string } {
  const phase = useRooms((s) => s.phase);
  const sessionId = useRooms((s) => s.sessionId);
  const events = useCity((s) => s.events);
  const status = useCity((s) => s.status);
  const [server, setServer] = useState<AgendaItem[] | null | undefined>(undefined);
  useEffect(() => {
    if (phase !== 'ready') return;
    // the calendar data feeds the agenda (and keeps the map's framing clear of this panel)
    useCity.getState().setCalendar(true);
    if (!sessionId || isFixture()) { setServer(null); return; }
    let live = true;
    afterChunk() // the world's chunk first
      .then(() => fetch(`/api/sessions/${encodeURIComponent(sessionId)}/agenda?limit=12`))
      .then((r) => (r.ok ? r.json() : null))
      .then((j: unknown) => {
        if (!live) return;
        const o = (j && typeof j === 'object' ? j : {}) as Record<string, unknown>;
        const list = [o.rows, o.items, o.events, o.agenda].find(Array.isArray) as Record<string, unknown>[] | undefined;
        if (!list?.length) return setServer(null);
        const ask = useRooms.getState().ask;
        setServer(list.flatMap((x, i) => {
          const title = typeof x.title === 'string' ? x.title : typeof x.name === 'string' ? x.name : null;
          const t = typeof x.startsAt === 'string' ? Date.parse(x.startsAt) : NaN;
          if (!title || !Number.isFinite(t)) return [];
          const ref = x.ref && typeof x.ref === 'object' ? (x.ref as { kind: 'event'; id: string }) : null;
          const q = typeof x.ask === 'string' ? x.ask : null;
          const lat = typeof x.lat === 'number' ? x.lat : null, lng = typeof x.lng === 'number' ? x.lng : null;
          const url = typeof x.url === 'string' ? x.url : undefined;
          return [{ id: String(x.id ?? i), title, day: dayLabel(t), when: new Date(t).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' }),
            where: typeof x.where === 'string' ? x.where : typeof x.placeName === 'string' ? x.placeName : null,
            reason: typeof x.reason === 'string' ? x.reason : null,
            mine: !!x.mine || x.group === 'world' || x.group === 'now', on: x.group === 'now' || t <= Date.now(),
            open: () => {
              const g = useRooms.getState().graph;
              // one of your own rooms opens its card on the map; a city event flies to its venue
              if (ref?.id && ref.kind === 'event' && g?.events[ref.id]) { useRooms.getState().select(ref); world()?.flyTo(ref); }
              else if (lat != null && lng != null) {
                // a city event: its card opens with the flight (the city's own copy when loaded, else this row's)
                const id = String(x.id ?? ''), lc = title.toLowerCase();
                const known = useCity.getState().events.find((e) => e.id === id || e.name.toLowerCase() === lc);
                const ev: CityEvent = known ?? { id, name: title, startsAt: new Date(t).toISOString(), endsAt: typeof x.endsAt === 'string' ? x.endsAt : null,
                  lat, lng, placeName: typeof x.placeName === 'string' ? x.placeName : null, url: url ?? '', source: url && /devpost/.test(url) ? 'devpost' : 'luma',
                  hosts: [], attendeeCount: null, tags: [], postCount: 0, mine: false };
                useCity.getState().openEvent(ev);
                world()?.flyToCity(ev.id, undefined, { lat, lng, url });
              }
              else if (q) ask(q);
            } }];
        }));
      })
      .catch(() => live && setServer(null));
    return () => { live = false; };
  }, [phase, sessionId]);
  const city = useMemo((): AgendaItem[] => {
    const now = Date.now();
    const end = (e: CityEvent) => (e.endsAt ? Date.parse(e.endsAt) : Date.parse(e.startsAt) + 6 * 3600e3);
    const today = new Date(now); today.setHours(0, 0, 0, 0);
    // from today on; something that started earlier counts only while it is really on (a weekend, not a months-long online submission window)
    const keep = (e: CityEvent) => { const s = Date.parse(e.startsAt); return s >= today.getTime() ? s < now + 60 * DAY : end(e) >= now && end(e) - s <= 3 * DAY; };
    return events
      .filter((e) => keep(e) && (e.mine || inLayer(e, 'tech')))
      .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
      .slice(0, 40)
      .map((e) => ({ id: e.id, title: e.name, day: dayLabel(Date.parse(e.startsAt)), when: timeOf(e), where: e.placeName ?? null, mine: e.mine, on: Date.parse(e.startsAt) <= now,
        open: () => { useCity.getState().openEvent(e); world()?.flyToCity(e.id, undefined, e); } }));
  }, [events]);
  if (server) return { items: server, status: 'ready' };
  return { items: city, status: server === undefined && status !== 'error' ? (status === 'ready' ? 'ready' : 'loading') : status };
}

function Agenda() {
  const { items, status } = useAgenda();
  const [more, setMore] = useState(false);
  const shown = items.slice(0, more ? 12 : 4);
  return (
    <section className="cp-sec" aria-label="Agenda">
      <div className="cp-sec-hd"><span>Agenda</span>{items.length > 4 && <button type="button" className="lnk" onClick={() => setMore(!more)}>{more ? 'Less' : `${Math.min(items.length, 12)} upcoming`}</button>}</div>
      {status === 'loading' && !items.length && [0, 1, 2].map((i) => <div key={i} className="ag-row skel-row"><span className="skel" /></div>)}
      {status !== 'loading' && !items.length && <div className="cp-empty">Nothing on the agenda yet.</div>}
      {shown.map((it) => (
        <button key={it.id} type="button" className={`ag-row ${it.mine ? 'mine' : ''}`} onClick={it.open}>
          <span className="ag-when"><b>{it.on ? 'Now' : it.day}</b>{it.on ? '' : it.when}</span>
          <span className="ag-what"><b>{it.title}</b>{(it.reason || it.where) && <small>{it.reason ?? it.where}</small>}</span>
        </button>
      ))}
    </section>
  );
}

function StreetPassRow() {
  const enabled = useStreetPass((s) => s.enabled);
  const open = useStreetPass((s) => s.open);
  const setOpen = useStreetPass((s) => s.setOpen);
  const passes = useStreetPass((s) => s.passes);
  const phase = useRooms((s) => s.phase);
  const sessionId = useRooms((s) => s.sessionId);
  useEffect(() => { if (sessionId && (phase === 'ready' || phase === 'building')) void useStreetPass.getState().load(); }, [sessionId, phase]);
  const today = passes.filter(isToday).length;
  return (
    <section className={`cp-sec cp-street ${open ? 'open' : ''}`} aria-label="StreetPass">
      <button type="button" className="sp-rowbtn" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg className="ic" width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden><circle cx="6" cy="9" r="3.2" stroke="currentColor" strokeWidth="1.4" /><circle cx="12" cy="9" r="3.2" stroke="currentColor" strokeWidth="1.4" /></svg>
        <b>StreetPass</b>
        <span className="sp-state">{enabled ? 'On' : 'Off'}{today ? ` · ${today} today` : ''}</span>
        <svg className="chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden><path d="M3 2l3 3-3 3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /></svg>
      </button>
      {open && <StreetPassPanel />}
    </section>
  );
}

function LocationButton() {
  const located = useRooms((s) => s.located);
  const setLocated = useRooms((s) => s.setLocated);
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    if (busy) return;
    setBusy(true);
    try { if (located) await setLocated(false); else await turnLocationOn(); } finally { setBusy(false); }
  };
  return (
    <button type="button" className={`cp-icb ${located ? 'on' : ''}`} onClick={flip} aria-pressed={located} aria-label={located ? 'Location on: turn off' : 'Location off: turn on'} title={located ? 'Location on' : 'Location off'}>
      <svg viewBox="0 0 18 18" fill="none"><path d="M9 16s5-4.6 5-8.6A5 5 0 0 0 4 7.4C4 11.4 9 16 9 16z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><circle cx="9" cy="7.4" r="1.8" stroke="currentColor" strokeWidth="1.4" />{!located && <path d="M3 3l12 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}</svg>
    </button>
  );
}

const home = () => {
  const s = useRooms.getState();
  s.select(null);
  s.setHighlight(null);
  world()?.flyHome();
};

/** N toggles the network view, H flies home (as before; the corner buttons are gone). */
function useViewKeys() {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey || useRooms.getState().phase !== 'ready') return;
      if (e.key === 'n' || e.key === 'N') useRooms.getState().toggleView();
      if ((e.key === 'h' || e.key === 'H') && useRooms.getState().view === 'map') home();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
}

export function Companion() {
  const phase = useRooms((s) => s.phase);
  const name = useRooms((s) => s.name);
  const builtAt = useRooms((s) => s.builtAt);
  const answers = useRooms((s) => s.answers);
  const view = useRooms((s) => s.view);
  const ask = useRooms((s) => s.ask);
  const toggleView = useRooms((s) => s.toggleView);
  const swarm = useSwarm();
  const { brief, fresh } = useBriefing(!!swarm?.settled, swarm?.revision ?? null);
  // the city calendar data feeds the agenda, and its flag keeps the map's framing clear of this panel
  useEffect(() => { if (phase === 'ready') useCity.getState().setCalendar(true); }, [phase]);
  const skip = useRooms((s) => s.skip);
  // when the build settles the swarm folds into the door, then the briefing takes the panel
  const [folding, setFolding] = useState(false);
  const wasBuilding = useRef(false);
  useEffect(() => {
    if (phase === 'building') { wasBuilding.current = true; return; }
    if (phase !== 'ready' || !wasBuilding.current) return;
    wasBuilding.current = false;
    setFolding(true);
    const t = setTimeout(() => setFolding(false), COLLAPSE_MS + 50);
    return () => clearTimeout(t);
  }, [phase]);
  const [showAnswer, setShowAnswer] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const newest = answers[0]?.id ?? null;
  useEffect(() => { setShowAnswer(newest != null); }, [newest]);
  // a person's page: opening one sets the answer aside; asking from it shows the answer, and back returns to the page
  const personId = usePersonView((s) => s.id);
  const trail = usePersonView((s) => s.trail.length);
  const fromAnswer = useRef(false);
  const showRef = useRef(false);
  showRef.current = showAnswer && answers.length > 0;
  useEffect(() => {
    if (personId) { if (showRef.current) fromAnswer.current = true; setShowAnswer(false); return; }
    // closing a page opened from an answer goes back to that answer
    if (fromAnswer.current) { fromAnswer.current = false; setShowAnswer(true); }
  }, [personId]);
  // a deep link (?p=<id>) opens that person once the world is up
  useEffect(() => {
    if (phase !== 'ready') return;
    const p = new URLSearchParams(window.location.search).get('p');
    if (p && !usePersonView.getState().id) usePersonView.getState().open(p);
  }, [phase]);
  // Esc walks back out of a person's page (dialogs and the ask box keep their own Esc)
  useEffect(() => {
    if (!personId) return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.su-veil') || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      usePersonView.getState().back();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [personId]);
  useViewKeys();
  const live = phase === 'building' || phase === 'ready';
  const answering = showAnswer && answers.length > 0;

  const openDoor = (d: BriefDoor) => {
    setActive(d.id);
    // a person's door opens their page, led by the door's own action
    if (d.ref?.kind === 'person') { usePersonView.getState().open(d.ref.id, { label: d.action ?? 'Ask about this door', ask: d.ask }); return; }
    const s = useRooms.getState();
    // light it now; the answer frames the map (framing one ref on its own dove into a single building)
    if (d.ref && view === 'map' && (d.ref.kind === 'event' || d.ref.kind === 'place')) s.setHighlight({ nodes: [d.ref], edges: [] });
    ask(d.ask);
  };
  const back = () => {
    setShowAnswer(false);
    if (usePersonView.getState().id) return; // back to the person's page
    const s = useRooms.getState();
    s.setHighlight(null);
  };
  const person = !!personId && !answering;

  return (
    <aside className={`companion reveal ${live ? '' : 'off'} ${phase === 'building' || folding ? 'building' : ''} ${answering || person ? 'answering' : ''} ${person ? 'personview' : ''}`} aria-label="Doors companion">
      <SheetHandle />
      <header className="cp-hd">
        {answering || person ? (
          <button type="button" className="cp-back" onClick={answering ? back : () => usePersonView.getState().back()} aria-label={answering ? (personId ? 'Back to their page' : 'Back to your doors') : trail ? 'Back to the last person' : fromAnswer.current ? 'Back to the answer' : 'Back to your doors'}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden><path d="M8.5 3 4.5 7l4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
            {answering ? (personId ? 'Back' : 'Your doors') : trail || fromAnswer.current ? 'Back' : 'Your doors'}
          </button>
        ) : (
          <div className="cp-brand"><DoorMark />Doors</div>
        )}
        <span className="cp-sp" />
        {phase === 'building' && <span className="cp-status bp-time" title="Time since your agents started"><Elapsed from={builtAt} /></span>}
        {phase === 'ready' && (
          <>
            {view === 'map' && (
              <button type="button" className="cp-icb" onClick={home} aria-label="Back to home view" title="Home (H)">
                <svg viewBox="0 0 18 18" fill="none"><path d="M3 8.2 9 3l6 5.2V15H11v-4H7v4H3z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>
              </button>
            )}
            <button type="button" className={`cp-icb ${view === 'network' ? 'on' : ''}`} onClick={toggleView} aria-pressed={view === 'network'} aria-label={view === 'map' ? 'Network view' : 'Back to map'} title={view === 'map' ? 'Network (N)' : 'Back to map (N)'}>
              <svg viewBox="0 0 18 18" fill="none"><circle cx="4" cy="5" r="2.2" stroke="currentColor" strokeWidth="1.5" /><circle cx="14" cy="4" r="2.2" stroke="currentColor" strokeWidth="1.5" /><circle cx="9" cy="13.5" r="2.2" stroke="currentColor" strokeWidth="1.5" /><path d="M6 5.6 12 4.4M5.2 6.9l2.7 4.8M12.8 6l-2.6 5.6" stroke="currentColor" strokeWidth="1.3" /></svg>
            </button>
            <LocationButton />
          </>
        )}
      </header>

      <div className="cp-body">
        {(phase === 'building' || folding) && (
          <>
            <BuildPanel swarm={swarm} leaving={folding} onSkip={phase === 'building' && !isDemo() && swarm && swarm.agents.length > 0 ? skip : undefined} />
            {/* the agents themselves get the stage beside the panel while the world builds */}
            {swarm && swarm.agents.length > 0 && <SwarmStage swarm={swarm} folding={folding} />}
          </>
        )}
        {phase === 'ready' && !folding && answering && <AnswerPanel />}
        {phase === 'ready' && !folding && person && <PersonView />}
        {phase === 'ready' && !folding && !answering && !person && (
          <div className="cp-brief" key={brief ? 'brief' : 'wait'}>
            {brief ? <div className="cp-say"><p className="cp-lead">{brief.lead}</p><StatChips swarm={swarm} text={brief.stats} /></div> : (
              <div className="cp-finding" role="status">
                {swarm && swarm.agents.length > 0 ? <BuildPanel swarm={swarm} title="Finding your doors" /> : <p className="cp-lead">Finding your doors<span className="cp-ell" aria-hidden /></p>}
              </div>
            )}
            {brief && brief.doors.length > 0 && (
              <div className="door-list">
                {brief.doors.map((d, i) => <DoorTile key={d.id} d={d} n={i} active={active === d.id} arrived={fresh.has(d.id)} onOpen={openDoor} />)}
              </div>
            )}
            {brief && brief.chips.length > 0 && (
              <div className="cp-chips">
                {brief.chips.map((c) => <button key={c.label} type="button" className="cp-chip" onClick={() => ask(c.ask)}>{c.label}</button>)}
              </div>
            )}
            {answers.length > 0 && (
              <button type="button" className="cp-resume" onClick={() => setShowAnswer(true)}>
                <span>Last answer</span><b>{answers[0].query}</b>
              </button>
            )}
            {brief && (
              <>
                <Agenda />
                {swarm && swarm.agents.length > 0 && <AgentsPill swarm={swarm} />}
                <StreetPassRow />
              </>
            )}
          </div>
        )}
      </div>

      <div className="cp-ask"><AskBar /></div>
      {phase === 'ready' && !folding && swarm && <SwarmDock swarm={swarm} />}
    </aside>
  );
}
