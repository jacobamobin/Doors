'use client';
import { StreetPassToast } from './StreetPass';
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { isDemo, isFixture } from '@/state/api';
import { startLoop } from '@/world/loop';
import { installSprings } from './springs';
import { Candidates } from './EntryScreen';
import { Landing } from './Landing';
import { SignUpBlock } from './SignUp';
import { Launch } from './Launch';
import { HowItWorks } from './HowItWorks';
import { SourcesPanel } from './Panels';
import { ConnectionCard } from './ConnectionCard';
import { PersonPeek } from './PersonPeek';
import { HereNow } from './HereNow';
import { useCity } from '@/state/city';
import { CityCard } from './CityCard';
import { Companion } from './Companion';
import { DoorPass } from './DoorIntro';
import { CityRipple } from './CityRipple';
import { Lightbox } from './Posts';
import { worldChunk } from '@/state/chunk';
import { WorldSync } from './WorldSync';

// the world's chunk is the first thing requested, before the session, graph, swarm or any portrait
if (typeof window !== 'undefined') void worldChunk().catch(() => {});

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
    worldChunk()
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

/** The sign-up block, top right of the app once a world is open. */
function AppSignUp() {
  const phase = useRooms((s) => s.phase);
  if (phase !== 'building' && phase !== 'ready') return null;
  return <div className="su-app"><SignUpBlock /></div>;
}

export function Rooms() {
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
  return (
    <>
      <WorldCanvas />
      <WorldSync />
      <div className="ui doors">
        <CityCard />
        <OsmCredit />
        <SourcesPanel />
        <ConnectionCard />
        <PersonPeek />
        <Companion />
        <HereNow />
        <IntroListener />
        <StreetPassToast />
        <AppSignUp />
      </div>
      <Lightbox />
      <Candidates />
      <Landing />
      <HowItWorks />
      <Launch />
      <DoorPass />
      <CityRipple />
    </>
  );
}
