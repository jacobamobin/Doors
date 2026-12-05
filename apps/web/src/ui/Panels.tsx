'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { clock } from '@/state/clock';
import { isDemo } from '@/state/api';
import { hostOf } from './Avatar';

/** A number that counts towards its value on a spring instead of jumping. */
export function Counter({ value }: { value: number }) {
  const [shown, setShown] = useState(value);
  const st = useRef({ x: value, v: 0 });
  useEffect(() => {
    const off = clock.onTick((dt) => {
      const s = st.current;
      const k = 40, c = 2 * Math.sqrt(k);
      s.v += (k * (value - s.x) - c * s.v) * dt;
      s.x += s.v * dt;
      if (Math.abs(value - s.x) < 0.5 && Math.abs(s.v) < 0.5) s.x = value;
      setShown((p) => (Math.round(s.x) === p ? p : Math.round(s.x)));
    });
    return () => { off(); };
  }, [value]);
  return <>{shown.toLocaleString('en-CA')}</>;
}

export function AgentPanel() {
  const phase = useRooms((s) => s.phase);
  const evs = useRooms((s) => s.agentEvents);
  const stats = useRooms((s) => s.stats);
  const skip = useRooms((s) => s.skip);
  const rows = useMemo(() => {
    const m = new Map<string, { agent: string; done: number; status: string; msg: string; at: number }>();
    for (const e of evs) {
      const r = m.get(e.agent) ?? { agent: e.agent, done: 0, status: 'running', msg: '', at: 0 };
      if (e.status === 'done') r.done++;
      r.status = e.status;
      r.msg = e.message;
      r.at = e.seq;
      m.set(e.agent, r);
    }
    return [...m.values()];
  }, [evs]);
  const max = Math.max(1, ...rows.map((r) => r.done));
  const show = phase === 'building' || phase === 'ready';
  const ticker = phase === 'ready';
  const last = evs[evs.length - 1];
  const pages = evs.filter((e) => e.status === 'done' && e.url).length;
  return (
    <div className={`side left glass reveal ${show ? '' : 'off'} ${ticker ? 'ticker' : ''}`}>
      <div className="side-hd">
        <span className={`dot ${ticker ? 'ok' : 'live'}`} />
        {ticker ? (
          <span className="ticker-line"><b>Agents</b>&nbsp;&nbsp;{pages} pages read for you · <Counter value={stats.agentsRunning} /> running across Rooms</span>
        ) : (
          <>
            <b>Agents</b>
            <span className="sp" />
            <span>{pages} pages for you</span>
          </>
        )}
      </div>
      <div className="stats">
        <div className="stat"><b><Counter value={stats.agentsRunning} /></b><span>agents running</span></div>
        <div className="stat"><b><Counter value={stats.pagesRead} /></b><span>pages read</span></div>
        <div className="stat"><b><Counter value={stats.sessions} /></b><span>worlds built</span></div>
      </div>
      <div className="side-body">
        {rows.map((r) => (
          <div key={r.agent} className={`arow ${r.status === 'running' ? '' : 'done'}`}>
            <span className={`dot ${r.status === 'running' ? 'live' : r.status === 'failed' ? 'bad' : 'ok'}`} />
            <span className="nm">{r.agent}</span>
            <span className="ct">{r.done}</span>
            <span className="msg">{r.msg}</span>
            <span className="bar"><i style={{ width: `${Math.max(6, (r.done / max) * 100)}%` }} /></span>
          </div>
        ))}
        {!ticker && phase === 'building' && !isDemo() && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '6px 4px 0' }}>
            <button className="btn sm" onClick={skip}>Skip intro</button>
          </div>
        )}
      </div>
      {last && null}
    </div>
  );
}

export function SourcesPanel() {
  const phase = useRooms((s) => s.phase);
  const evs = useRooms((s) => s.agentEvents);
  const graph = useRooms((s) => s.graph);
  const answers = useRooms((s) => s.answers.length);
  const sources = useMemo(() => {
    const seen = new Map<string, { url: string; title: string; people: Set<string>; events: Set<string> }>();
    for (const e of evs) {
      if (!e.url || e.status !== 'done') continue;
      if (!seen.has(e.url)) seen.set(e.url, { url: e.url, title: e.message, people: new Set(), events: new Set() });
    }
    if (graph) for (const ed of graph.edges) {
      const s = seen.get(ed.sourceUrl);
      if (!s) continue;
      for (const n of [ed.src, ed.dst]) (n.kind === 'person' ? s.people : n.kind === 'event' ? s.events : s.people).add(n.id);
    }
    // events also come from their own pages
    if (graph) for (const ev of Object.values(graph.events)) seen.get(ev.url)?.events.add(ev.id);
    return [...seen.values()].reverse();
  }, [evs, graph]);
  const show = (phase === 'building' || phase === 'ready') && sources.length > 0 && answers === 0;
  return (
    <div className={`side right glass reveal ${show ? '' : 'off'} ${phase === 'ready' ? 'ticker' : ''}`}>
      <div className="side-hd"><b>Sources</b><span className="sp" /><span>{sources.length} pages</span></div>
      <div className="side-body">
        {sources.slice(0, 40).map((s) => (
          <a key={s.url} className="scard" href={s.url} target="_blank" rel="noreferrer">
            <span className="host">{hostOf(s.url)}</span>
            <div className="tt">{s.title}</div>
            <div className="found">
              {s.people.size || s.events.size
                ? `Found ${[s.people.size ? `${s.people.size} ${s.people.size === 1 ? 'person' : 'people'}` : '', s.events.size ? `${s.events.size} event${s.events.size === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ')}`
                : 'Read'}
            </div>
          </a>
        ))}
      </div>
    </div>
  );
}
