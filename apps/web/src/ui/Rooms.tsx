'use client';
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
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

export function Rooms() {
  const phase = useRooms((s) => s.phase);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    installSprings(document.documentElement);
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
      </div>
      <Candidates />
      <EntryScreen />
    </>
  );
}
