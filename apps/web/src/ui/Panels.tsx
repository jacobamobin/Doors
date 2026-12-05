'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { clock } from '@/state/clock';
import { isDemo } from '@/state/api';
import { hostOf } from './Avatar';
import { loadImage } from './images';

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
  const totals = useRooms((s) => s.totals);
  const local = useMemo(() => {
    const urls = new Set<string>(), hosts = new Set<string>();
    for (const e of evs) if (e.url) { urls.add(e.url); hosts.add(hostOf(e.url)); }
    let people = 0, events = 0;
    if (graph) {
      for (const id of Object.keys(graph.people)) if (id !== graph.meId && revealed.has(id)) people++;
      for (const id of Object.keys(graph.events)) if (revealed.has(id)) events++;
    }
    return { pages: urls.size, sites: hosts.size, people, events, links: graph ? graph.edges.length : 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [evs, graph, revealed, revealed.size]);
  // the server's totals (the fixture sends none); never below what is already on screen
  return totals
    ? { pages: Math.max(local.pages, totals.pagesRead), sites: Math.max(local.sites, totals.sourcesSearched), people: Math.max(local.people, totals.peopleFound), events: Math.max(local.events, totals.eventsFound), links: Math.max(local.links, totals.linksFound) }
    : local;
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
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let origin = '';
    try { origin = new URL(url).origin; } catch { return; }
    const want = `/portrait?u=${encodeURIComponent(origin + '/favicon.ico')}&s=32`;
    let live = true;
    loadImage(want, true).then((img) => live && setSrc(img ? want : null));
    return () => { live = false; };
  }, [url]);
  return (
    <span className="fav">
      <i>{host.replace(/^www\./, '')[0]?.toUpperCase()}</i>
      {src && <img src={src} alt="" />}
    </span>
  );
}

export function SourcesPanel() {
  const phase = useRooms((s) => s.phase);
  const evs = useRooms((s) => s.agentEvents);
  const graph = useRooms((s) => s.graph);
  const answers = useRooms((s) => s.answers.length);
  const sources = useMemo(() => {
    // one row per page: it appears when an agent starts reading it, and settles when it finishes
    const seen = new Map<string, { url: string; title: string; status: string; result: string | null; people: Set<string>; events: Set<string> }>();
    for (const e of evs) {
      if (!e.url) continue;
      const have = seen.get(e.url);
      if (!have) seen.set(e.url, { url: e.url, title: e.message.replace(/^Reading\s+/, ''), status: e.status, result: e.status === 'running' ? null : e.message, people: new Set(), events: new Set() });
      else { have.status = e.status; if (e.status !== 'running') have.result = e.message; }
    }
    if (graph) for (const ed of graph.edges) {
      const s = seen.get(ed.sourceUrl);
      if (!s) continue;
      for (const n of [ed.src, ed.dst]) (n.kind === 'event' ? s.events : s.people).add(n.id);
    }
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
            <div className={`found ${s.status === 'running' ? 'reading' : ''}`}>
              {s.status === 'running'
                ? <><i className="spin" />Reading</>
                : s.result && s.result !== s.title && !/^Reading/.test(s.result)
                  ? s.result.replace(/^[^:]{0,80}:\s*/, '')
                  : s.people.size || s.events.size
                    ? `Found ${[s.people.size ? `${s.people.size} ${s.people.size === 1 ? 'person' : 'people'}` : '', s.events.size ? `${s.events.size} event${s.events.size === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ')}`
                    : 'Read'}
            </div>
          </a>
        ))}
      </div>
    </div>
  );
}
