'use client';
import { turnLocationOn } from './location';
import { StreetPassButton, StreetPassPanel, StreetPassToast } from './StreetPass';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { isDemo, isFixture } from '@/state/api';
import { startLoop } from '@/world/loop';
import { installSprings } from './springs';
import { EntryScreen, Candidates } from './EntryScreen';
import { Scrubber } from './Scrubber';
import { AgentPanel, SourcesPanel } from './Panels';
import { AskBar } from './AskBar';
import { ConnectionCard } from './ConnectionCard';
import { PersonPeek } from './PersonPeek';
import { AnswerPanel } from './AnswerPanel';
import { HereNow } from './HereNow';
import { world } from '@/world/instance';
import { layerCounts, useCity, type CityLayerFilter } from '@/state/city';
import { CityCard } from './CityCard';
import { Calendar } from './Calendar';
import { Lightbox } from './Posts';

export function WorldCanvas() {
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  // bumped when the GPU device is lost: the world is rebuilt on a fresh canvas
  const [gen, setGen] = useState(0);
  useEffect(() => {
    // each mount gets its own canvas and overlays: a WebGPU context must never be shared between
    // two renderers (StrictMode mounts twice, and the first world may finish loading last)
    const h = host.current!;
    const canvas = document.createElement('canvas');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'world-arcs');
    const labels = document.createElement('div');
    labels.className = 'world-labels';
    h.prepend(canvas, svg, labels);
    let disposed = false;
    let api: { dispose(): void } | null = null;
    import('@/world/renderer')
      .then(({ createWorld }) => createWorld({ host: h, canvas, labels, svg, onLost: () => { if (!disposed) setTimeout(() => setGen((g) => g + 1), 300); } }))
      .then((w) => { if (disposed) w.dispose(); else { api = w; w.activate(); } })
      .catch((e) => { if (!disposed) { console.error('world failed to start', e); setFailed(true); } });
    return () => {
      disposed = true;
      try { api?.dispose(); } catch (e) { console.warn("map dispose", e); }
      canvas.remove(); svg.remove(); labels.remove();
    };
  }, [gen]);
  return (
    <div className="world" ref={host}>
      {failed && <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'var(--muted)' }}>This browser cannot draw the map.</div>}
    </div>
  );
}

function ViewToggle() {
  const phase = useRooms((s) => s.phase);
  const view = useRooms((s) => s.view);
  const toggle = useRooms((s) => s.toggleView);
  const home = () => {
    const s = useRooms.getState();
    s.select(null);
    s.setHighlight(null);
    world()?.flyHome();
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || useRooms.getState().phase !== 'ready') return;
      if (e.key === 'n' || e.key === 'N') toggle();
      if ((e.key === 'h' || e.key === 'H') && useRooms.getState().view === 'map') home();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [toggle]);
  return (
    <div className={`corner l reveal ${phase === 'ready' ? '' : 'off'}`}>
      <button className="mode glass glass-strong" onClick={toggle}>
        {view === 'map' ? (
          <svg className="ic" viewBox="0 0 18 18" fill="none"><circle cx="4" cy="5" r="2.2" stroke="currentColor" strokeWidth="1.5" /><circle cx="14" cy="4" r="2.2" stroke="currentColor" strokeWidth="1.5" /><circle cx="9" cy="13.5" r="2.2" stroke="currentColor" strokeWidth="1.5" /><path d="M6 5.6 12 4.4M5.2 6.9l2.7 4.8M12.8 6l-2.6 5.6" stroke="currentColor" strokeWidth="1.3" /></svg>
        ) : (
          <svg className="ic" viewBox="0 0 18 18" fill="none"><path d="M2 5.5 6.5 3.5l5 2 4.5-2v9l-4.5 2-5-2L2 14.5z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><path d="M6.5 3.5v9M11.5 5.5v9" stroke="currentColor" strokeWidth="1.3" /></svg>
        )}
        {view === 'map' ? 'Network' : 'Back to map'}<kbd>N</kbd>
      </button>
      {view === 'map' && (
        <button className="mode glass glass-strong home-btn" onClick={home} aria-label="Back to home view" title="Home (H)">
          <svg className="ic" viewBox="0 0 18 18" fill="none"><path d="M3 8.2 9 3l6 5.2V15H11v-4H7v4H3z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>
        </button>
      )}
      {view === 'map' && <LocationToggle />}
      {view === 'map' && <StreetPassButton />}
    </div>
  );
}

/** Location sharing for the running session: off forgets the coordinates and the here-now pill. */
function LocationToggle() {
  const located = useRooms((s) => s.located);
  const setLocated = useRooms((s) => s.setLocated);
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (located) await setLocated(false);
      else await turnLocationOn();
    } finally { setBusy(false); }
  };
  return (
    <button className={`mode glass glass-strong home-btn loc-btn ${located ? 'on' : ''}`} onClick={flip} aria-pressed={located} aria-label={located ? 'Location on: turn off' : 'Location off: turn on'} title={located ? 'Location on' : 'Location off'}>
      <svg className="ic" viewBox="0 0 18 18" fill="none"><path d="M9 16s5-4.6 5-8.6A5 5 0 0 0 4 7.4C4 11.4 9 16 9 16z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><circle cx="9" cy="7.4" r="1.8" stroke="currentColor" strokeWidth="1.4" />{!located && <path d="M3 3l12 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}</svg>
    </button>
  );
}

const FILTERS: [CityLayerFilter, string][] = [['hackathons', 'Hackathons'], ['tech', 'Tech'], ['all', 'All']];

/** The city layer and calendar switches, at the end of the top bar. Both off unless asked for. */
function CityToggles() {
  const on = useCity((s) => s.on);
  const cal = useCity((s) => s.calendar);
  const status = useCity((s) => s.status);
  const setOn = useCity((s) => s.setOn);
  const setCalendar = useCity((s) => s.setCalendar);
  const phase = useRooms((s) => s.phase);
  const filter = useCity((s) => s.filter);
  const setFilter = useCity((s) => s.setFilter);
  // `?city=1` on arrival: fetch once the world is up
  useEffect(() => { if (on && (phase === 'ready' || phase === 'building')) void useCity.getState().load(); }, [on, phase]);
  // the chips say how many each shows: everything is fetched once in the background for the counts
  useEffect(() => { if (on && status === 'ready') void useCity.getState().loadAll(); }, [on, status]);
  const events = useCity((s) => s.events);
  const counts = useMemo(() => layerCounts(events), [events]);
  const short = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
  return (
    <div className="city-tg">
      <button className={`tg ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => setOn(!on)} title={on ? 'Hide Toronto events' : 'Show every Toronto tech event'}>
        <svg className="ic" viewBox="0 0 18 18" fill="none"><path d="M2.5 15.5h13M4 15.5V8l3-1.5v9M7 15.5V4.5L11 3v12.5M11 15.5V7l3.5 1.5v7" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
        Toronto{on && status === 'loading' ? <i className="spin" /> : null}
      </button>
      {on && (
        <div className="city-f" role="radiogroup" aria-label="Which events">
          {FILTERS.map(([f, label]) => (
            <button key={f} role="radio" aria-checked={filter === f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{label}{status === 'ready' && counts[f] > 0 ? <small>{short(counts[f])}</small> : null}</button>
          ))}
        </div>
      )}
      <button className={`tg ${cal ? 'on' : ''}`} aria-pressed={cal} onClick={() => setCalendar(!cal)} title="Calendar of Toronto events">
        <svg className="ic" viewBox="0 0 18 18" fill="none"><rect x="2.5" y="3.5" width="13" height="12" rx="2.5" stroke="currentColor" strokeWidth="1.4" /><path d="M2.5 7.5h13M6 2v3M12 2v3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
        Calendar
      </button>
    </div>
  );
}

/** The city map's data credit (OpenStreetMap's licence asks for it wherever the map shows). */
function OsmCredit() {
  const on = useCity((s) => s.on);
  const view = useRooms((s) => s.view);
  const phase = useRooms((s) => s.phase);
  if (!on || view !== 'map' || phase !== 'ready') return null;
  return <a className="osm-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>;
}

/** Listens for a bridge saying yes on an intro page (any tab) and confirms the link. */
function IntroListener() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let ch: BroadcastChannel | null = null;
    let t: ReturnType<typeof setTimeout> | null = null;
    try {
      ch = new BroadcastChannel('rooms');
      ch.onmessage = (e) => {
        if (e.data?.type !== 'intro-yes') return;
        const s = useRooms.getState();
        s.confirmIntro(e.data.bridgeId);
        const b = s.graph?.people[e.data.bridgeId];
        setMsg(`${b?.name.split(' ')[0] ?? 'They'} said yes. The link is confirmed.`);
        if (t) clearTimeout(t);
        t = setTimeout(() => setMsg(null), 3200);
      };
    } catch { /* no BroadcastChannel */ }
    return () => { ch?.close(); if (t) clearTimeout(t); };
  }, []);
  return <div className={`toast ${msg ? 'on' : ''}`}>{msg}</div>;
}

export function Rooms() {
  const phase = useRooms((s) => s.phase);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    installSprings(document.documentElement);
    if (isDemo()) document.documentElement.classList.add('demo');
    const sid = new URLSearchParams(window.location.search).get('s');
    if (sid && !isFixture()) void useRooms.getState().resume(sid);
    startLoop();
    setMounted(true);
  }, []);
  if (!mounted) return null; // client-only: the world, clocks and dates have no server rendering
  const live = phase === 'building' || phase === 'ready';
  return (
    <>
      <WorldCanvas />
      <div className="ui">
        <div className={`topbar glass reveal ${live ? '' : 'off'}`}>
          <div className="brand"><i />Rooms</div>
          <Scrubber />
          <CityToggles />
        </div>
        <Calendar />
        <CityCard />
        <OsmCredit />
        <AgentPanel />
        <SourcesPanel />
        <ConnectionCard />
        <PersonPeek />
        <AnswerPanel />
        <AskBar />
        <ViewToggle />
        <HereNow />
        <IntroListener />
        <StreetPassPanel />
        <StreetPassToast />
      </div>
      <Lightbox />
      <Candidates />
      <EntryScreen />
    </>
  );
}
