'use client';
import { useEffect, useMemo, useRef } from 'react';
import type { Graph } from '@rooms/core';
import { useRooms } from '@/state/store';
import { world } from '@/world/instance';

const HERE_NOW = "You're here now";

/** The event the user is at right now (marked by the server when they open Rooms at the venue). */
export function hereNowEvent(g: Graph | null): string | null {
  if (!g) return null;
  const e = g.edges.find((x) => x.kind === 'attended' && x.evidence === HERE_NOW && (x.src.id === g.meId || x.dst.id === g.meId));
  if (!e) return null;
  const ev = e.src.kind === 'event' ? e.src : e.dst;
  return g.events[ev.id] ? ev.id : null;
}

/** "You're at HackAI Toronto right now": a banner that appears once and flies the camera there. */
export function HereNow() {
  const graph = useRooms((s) => s.graph);
  const phase = useRooms((s) => s.phase);
  const answered = useRooms((s) => s.answers.length > 0);
  const select = useRooms((s) => s.select);
  const ask = useRooms((s) => s.ask);
  const id = useMemo(() => hereNowEvent(graph), [graph]);
  const flown = useRef<string | null>(null);
  const ev = id ? graph?.events[id] : null;
  const place = ev?.placeId ? graph?.places[ev.placeId] : null;
  useEffect(() => {
    if (!id || flown.current === id) return;
    flown.current = id;
    // let the pillar rise first, then go there
    const t = setTimeout(() => world()?.frame([{ kind: 'event', id }], 0), 900);
    return () => clearTimeout(t);
  }, [id]);
  const mapView = useRooms((s) => s.view === 'map');
  const located = useRooms((s) => s.located);
  const show = !!ev && (phase === 'building' || phase === 'ready') && !answered && mapView && located;
  return (
    <div className={`herenow glass glass-strong ${show ? 'on' : ''}`} role="status">
      {ev && (
        <>
          <span className="pin"><i /></span>
          <span className="tx">You&rsquo;re at <b>{ev.name}</b> right now{place ? <small> · {place.name}</small> : null}</span>
          <button className="btn xs" onClick={() => { select({ kind: 'event', id: ev.id }); world()?.flyTo({ kind: 'event', id: ev.id }); }}>Show me</button>
          {phase === 'ready' && <button className="btn xs accent" onClick={() => ask(`Who should I team with at ${ev.name}?`)}>Who to team with</button>}
        </>
      )}
    </div>
  );
}
