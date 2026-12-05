'use client';
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { isDemo } from '@/state/api';
import { startLoop } from '@/world/loop';
import { installSprings } from './springs';
import { EntryScreen, Candidates } from './EntryScreen';
import { Scrubber } from './Scrubber';
import { AgentPanel, SourcesPanel } from './Panels';
import { AskBar } from './AskBar';
import { ConnectionCard } from './ConnectionCard';
import { AnswerPanel } from './AnswerPanel';

function WorldCanvas() {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let api: { dispose(): void } | null = null;
    import('@/world/renderer')
      .then(({ createWorld }) => createWorld({ host: host.current!, canvas: canvas.current!, labels: labels.current!, svg: svg.current! }))
      .then((w) => { if (disposed) w.dispose(); else api = w; })
      .catch((e) => { console.error('world failed to start', e); setFailed(true); });
    return () => { disposed = true; api?.dispose(); };
  }, []);
  return (
    <div className="world" ref={host}>
      <canvas ref={canvas} />
      <svg className="world-arcs" ref={svg} />
      <div className="world-labels" ref={labels} />
      {failed && <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'var(--muted)' }}>This browser cannot draw the map.</div>}
    </div>
  );
}

function ViewToggle() {
  const phase = useRooms((s) => s.phase);
  const view = useRooms((s) => s.view);
  const toggle = useRooms((s) => s.toggleView);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.key === 'n' || e.key === 'N') && !(e.target instanceof HTMLInputElement) && useRooms.getState().phase === 'ready') toggle();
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
    </div>
  );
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
        </div>
        <AgentPanel />
        <SourcesPanel />
        <ConnectionCard />
        <AnswerPanel />
        <AskBar />
        <ViewToggle />
        <IntroListener />
      </div>
      <Candidates />
      <EntryScreen />
    </>
  );
}
