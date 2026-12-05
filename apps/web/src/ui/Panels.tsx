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

const AGENT_NAMES: Record<string, string> = {
  resolve_candidates: 'Finding you',
  rooms: 'Rooms',
  devpost_profile: 'Devpost profiles',
  devpost_project: 'Projects',
  devpost_hackathon: 'Hackathons',
  github_profile: 'GitHub',
  luma_event: 'Luma events',
  luma_profile: 'Luma profiles',
  place_research: 'Places',
  web_page: 'Web pages',
};
export const agentName = (a: string) => AGENT_NAMES[a] ?? a.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** Live numbers for this session's build, all from the real stream and graph. */
function useBuildStats() {
  const evs = useRooms((s) => s.agentEvents);
  const graph = useRooms((s) => s.graph);
  const revealed = useRooms((s) => s.revealed);
  useRooms((s) => s.revealVersion);
  return useMemo(() => {
    const urls = new Set<string>(), hosts = new Set<string>();
    for (const e of evs) if (e.url && e.status === 'done') { urls.add(e.url); hosts.add(hostOf(e.url)); }
    let people = 0, events = 0;
    if (graph) {
      for (const id of Object.keys(graph.people)) if (id !== graph.meId && revealed.has(id)) people++;
      for (const id of Object.keys(graph.events)) if (revealed.has(id)) events++;
    }
    return { pages: urls.size, sites: hosts.size, people, events };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [evs, graph, revealed, revealed.size]);
}

function Elapsed({ from }: { from: number | null }) {
  const [t, setT] = useState(0);
  useEffect(() => clock.onTick(() => setT((p) => { const n = from == null ? 0 : Math.floor(clock.now - from); return n === p ? p : n; })), [from]);
  return <span className="tnum">{Math.floor(t / 60)}:{String(t % 60).padStart(2, '0')}</span>;
}

export function AgentPanel() {
  const phase = useRooms((s) => s.phase);
  const evs = useRooms((s) => s.agentEvents);
  const name = useRooms((s) => s.name);
  const builtAt = useRooms((s) => s.builtAt);
  const skip = useRooms((s) => s.skip);
  const st = useBuildStats();
  const rows = useMemo(() => {
    const m = new Map<string, { agent: string; done: number; total: number; status: string; msg: string }>();
    for (const e of evs) {
      const r = m.get(e.agent) ?? { agent: e.agent, done: 0, total: 0, status: 'running', msg: '' };
      if (e.status !== 'running') r.done++;
      r.total++;
      r.status = e.status;
      r.msg = e.message;
      m.set(e.agent, r);
    }
    return [...m.values()];
  }, [evs]);
  const show = phase === 'building' || phase === 'ready';
  const ticker = phase === 'ready';
  const first = name.split(/\s+/)[0] || 'you';
  return (
    <div className={`side left glass reveal ${show ? '' : 'off'} ${ticker ? 'ticker' : ''}`}>
      <div className="side-hd">
        <span className={`dot ${ticker ? 'ok' : 'live'}`} />
        {ticker ? (
          <span className="ticker-line"><b>Your world</b>&nbsp;&nbsp;<span className="tnum">{st.people}</span> people · <span className="tnum">{st.events}</span> events · <span className="tnum">{st.pages}</span> pages read</span>
        ) : (
          <>
            <b className="ticker-line">Searching for {first}</b>
            <Elapsed from={builtAt} />
          </>
        )}
      </div>
      <div className="stats s4">
        <div className="stat"><b><Counter value={st.pages} /></b><span>pages read</span></div>
        <div className="stat"><b><Counter value={st.sites} /></b><span>sites searched</span></div>
        <div className="stat"><b><Counter value={st.people} /></b><span>people found</span></div>
        <div className="stat"><b><Counter value={st.events} /></b><span>events found</span></div>
      </div>
      <div className="side-body">
        {rows.map((r) => (
          <div key={r.agent} className={`arow ${r.status === 'running' ? '' : 'done'}`}>
            <span className={`dot ${r.status === 'running' ? 'live' : r.status === 'failed' ? 'bad' : 'ok'}`} />
            <span className="nm">{agentName(r.agent)}</span>
            <span className="ct">{r.done}</span>
            <span className="msg" key={r.msg}>{r.msg}</span>
          </div>
        ))}
        {!ticker && phase === 'building' && !isDemo() && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '6px 4px 0' }}>
            <button className="btn sm" onClick={skip}>Skip intro</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** A site's icon through the same-origin image proxy, with its first letter until it loads. */
function Favicon({ url }: { url: string }) {
  const host = hostOf(url);
  const [ok, setOk] = useState(false);
  let origin = '';
  try { origin = new URL(url).origin; } catch { /* bad url */ }
  return (
    <span className="fav">
      <i>{host.replace(/^www\./, '')[0]?.toUpperCase()}</i>
      {origin && <img src={`/portrait?u=${encodeURIComponent(origin + '/favicon.ico')}&s=32`} alt="" style={{ opacity: ok ? 1 : 0 }} onLoad={(e) => setOk(e.currentTarget.naturalWidth > 1)} />}
    </span>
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
      <div className="side-hd"><b>Sources</b><span className="sp" /><span className="tnum"><Counter value={sources.length} /> pages</span></div>
      <div className="side-body">
        {sources.slice(0, 40).map((s) => (
          <a key={s.url} className="scard" href={s.url} target="_blank" rel="noreferrer">
            <span className="host"><Favicon url={s.url} />{hostOf(s.url)}</span>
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
