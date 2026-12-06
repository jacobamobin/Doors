'use client';
import { brandPaths } from './brands';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { clock } from '@/state/clock';
import { isDemo } from '@/state/api';
import { hostOf } from './Avatar';
import { parseUrl } from './url';
import { LogoTile, Faces, TileRow } from './ring';
import { sourceOf, useLatestSwarm } from './swarm/data';
import { useRun } from './swarm/useRun';
import { loadImage } from './images';
import { cleanMsg, plural } from './format';
import { laneLine } from './profiles';
import { rowTitle } from './swarm/words';

/** a page's line in words: a lane's raw tool line ("Lane 5: read_stored https://…") as a sentence, a bare url as its site */
const pageLine = (raw: string, url: string) => {
  const t = cleanMsg(raw).trim();
  const lane = laneLine(t);
  if (lane) return lane;
  return !t || /^(https?:\/\/|www\.)\S+$/i.test(t) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t) ? `A page on ${hostOf(url)}` : t;
};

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
  rooms: 'Event rooms',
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

/** The live build inside the companion: four counters and one row per agent. */
export function BuildProgress() {
  const evs = useRooms((s) => s.agentEvents);
  const phase = useRooms((s) => s.phase);
  const skip = useRooms((s) => s.skip);
  const st = useBuildStats();
  const rows = useMemo(() => {
    const m = new Map<string, { agent: string; done: number; status: string; msg: string }>();
    for (const e of evs) {
      const r = m.get(e.agent) ?? { agent: e.agent, done: 0, status: 'running', msg: '' };
      if (e.status !== 'running') r.done++;
      r.status = e.status;
      r.msg = cleanMsg(e.message);
      m.set(e.agent, r);
    }
    return [...m.values()];
  }, [evs]);
  return (
    <div className="cp-build">
      <div className="stats s4">
        <div className="stat"><b><Counter value={st.pages} /></b><span>pages read</span></div>
        <div className="stat"><b><Counter value={st.sites} /></b><span>sites</span></div>
        <div className="stat"><b><Counter value={st.people} /></b><span>people</span></div>
        <div className="stat"><b><Counter value={st.events} /></b><span>events</span></div>
      </div>
      <div className="cp-agents">
        {rows.map((r) => (
          <div key={r.agent} className={`arow ${r.status === 'running' ? '' : 'done'}`}>
            <span className={`dot ${r.status === 'running' ? 'live' : r.status === 'failed' ? 'bad' : 'ok'}`} />
            <span className="nm">{agentName(r.agent)}</span>
            <span className="ct">{r.done}</span>
            <span className="msg" key={r.msg}>{r.msg}</span>
          </div>
        ))}
      </div>
      {phase === 'building' && !isDemo() && <button className="btn sm cp-skip" onClick={skip}>Skip ahead</button>}
    </div>
  );
}

export { Elapsed, useBuildStats };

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
      r.msg = cleanMsg(e.message);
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
          <span className="ticker-line tnum"><b>Your world</b>&nbsp;&nbsp;{plural(st.people, 'person', 'people')} · {plural(st.events, 'event')} · {plural(st.pages, 'page')} read</span>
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
      {brandPaths(host) ? <svg viewBox="0 0 24 24" width="14" height="14">{brandPaths(host)}</svg> : <><i>{host.replace(/^www\./, '')[0]?.toUpperCase()}</i>{src && <img src={src} alt="" />}</>}
    </span>
  );
}

/** the people a page named, as their faces (events as a count beside them) */
function SourceFaces({ ids, events }: { ids: string[]; events: number }) {
  const g = useRooms((s) => s.graph);
  const people = g ? ids.map((id) => g.people[id]).filter((p): p is NonNullable<typeof p> => !!p && p.id !== g.meId).map((p) => ({ id: p.id, name: p.name, photoUrl: p.photoUrl ?? null })) : [];
  return <span className="sc-found">{people.length > 0 && <Faces people={people} size={20} max={5} />}{events > 0 && <span className="sc-ev tnum">{plural(events, 'event')}</span>}</span>;
}

export function SourcesPanel() {
  const phase = useRooms((s) => s.phase);
  const evs = useRooms((s) => s.agentEvents);
  const graph = useRooms((s) => s.graph);
  const answers = useRooms((s) => s.answers.length);
  const swarm = useLatestSwarm();
  const { counts } = useRun(swarm);
  type Row = { url: string; title: string; status: string; result: string | null; people: Set<string>; events: Set<string>; count: number };
  const sources = useMemo((): Row[] => {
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
    // many near-identical pages (one per project, say) fold into one card under their event, or
    // their site section, with a count
    const all = [...seen.values()].reverse();
    const keyOf = (s: (typeof all)[number]) => {
      const seg = parseUrl(s.url)?.pathname.split('/')[1] ?? '';
      return s.events.size === 1 ? 'e:' + [...s.events][0] : `h:${hostOf(s.url)}/${seg}`;
    };
    const groups = new Map<string, typeof all>();
    for (const s of all) (groups.get(keyOf(s)) ?? groups.set(keyOf(s), []).get(keyOf(s))!).push(s);
    const out: Row[] = [];
    const done = new Set<string>();
    for (const s of all) {
      const k = keyOf(s);
      if (done.has(k)) continue;
      const list = groups.get(k)!;
      if (list.length < 3) { for (const x of list) out.push({ ...x, title: rowTitle({ title: pageLine(x.title, x.url), url: x.url }), result: x.result && (laneLine(cleanMsg(x.result)) ? null : cleanMsg(x.result)), count: 1 }); done.add(k); continue; }
      done.add(k);
      const people = new Set<string>(), events = new Set<string>();
      for (const x of list) { x.people.forEach((p) => people.add(p)); x.events.forEach((e) => events.add(e)); }
      const ev = k.startsWith('e:') && graph ? graph.events[k.slice(2)]?.name : null;
      out.push({ url: list[0].url, title: ev ?? `${k.split('/')[1] ? `${k.split('/')[1].replace(/[-_]+/g, ' ')} pages` : 'Pages'} on ${hostOf(list[0].url)}`, status: list.some((x) => x.status === 'running') ? 'running' : 'done', result: null, people, events, count: list.length });
    }
    return out;
  }, [evs, graph]);
  // the sites those pages are on, as the ring's logo tiles with their page counts
  const sites = useMemo(() => {
    const m = new Map<string, { site: string; host: string | null; n: number; live: boolean }>();
    for (const s of sources) {
      const site = sourceOf(s.url);
      const x = m.get(site) ?? { site, host: hostOf(s.url), n: 0, live: false };
      x.n += s.count; if (s.status === 'running') x.live = true;
      m.set(site, x);
    }
    return [...m.values()].sort((a, b) => b.n - a.n).slice(0, 8);
  }, [sources]);
  // the header's count is the same pages-read number every other screen shows (counts.ts: pages read for you, each once);
  // before the run reports, the pages listed here
  const pagesN = swarm && counts.pages > 0 ? counts.pages : sources.reduce((n, s) => n + s.count, 0);
  // once ready it is a pill above the answer column, so an answer never has to hide it
  const show = (phase === 'building' || phase === 'ready') && sources.length > 0 && (phase === 'ready' || answers === 0);
  return (
    <div className={`side right glass reveal ${show ? '' : 'off'} ${phase === 'ready' ? 'ticker' : ''}`}>
      <div className="side-hd"><b>Sources</b><span className="sp" /><span className="tnum"><Counter value={pagesN} /> {pagesN === 1 ? 'page' : 'pages'}</span></div>
      <div className="side-body">
        {sites.length > 1 && <TileRow label="Pages by site">{sites.map((x, k) => <LogoTile key={x.site} site={x.site} host={x.host} n={x.n} live={x.live} i={k} />)}</TileRow>}
        {sources.slice(0, 40).map((s) => (
          <a key={s.url} className="scard" href={s.url} target="_blank" rel="noreferrer">
            <span className="host"><Favicon url={s.url} />{hostOf(s.url)}{s.count > 1 && <em className="cnt">{plural(s.count, 'page')}</em>}</span>
            <div className="tt">{s.title}</div>
            <div className={`found ${s.status === 'running' ? 'reading' : ''}`}>
              {s.status === 'running'
                ? <><i className="spin" />Reading</>
                : s.result && s.result !== s.title && !/^Reading/.test(s.result)
                  ? s.result.replace(/^[^:]{0,80}:\s*/, '')
                  : s.people.size || s.events.size
                    ? <SourceFaces ids={[...s.people]} events={s.events.size} />
                    : 'Read'}
            </div>
          </a>
        ))}
      </div>
    </div>
  );
}
