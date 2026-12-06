'use client';
/**
 * The companion while the world builds: "Building your world", the run's own counters as chips, your profiles
 * with their true status, the sites being read with their page counts, and one plain line for what is being
 * read now. Every number comes from /swarm (or the session's stream before it answers); one that is absent
 * is left out, never computed.
 */
import { useMemo } from 'react';
import { useRooms } from '@/state/store';
import { Counter } from '../Panels';
import { LogoTile, Faces, TileRow } from '../ring';
import { laneLine, ownProfiles, panelProfiles, tileStatus, type Profile, type ProfileState } from '../profiles';
import { cleanMsg } from '../format';
import { siteLabel, type Swarm, type SwarmAgent } from './data';

import { pageTitle } from './Stage';
import { fmtRate } from './Fleet';

const HOSTS: Record<string, string> = { Devpost: 'devpost.com', GitHub: 'github.com', LinkedIn: 'linkedin.com', Instagram: 'instagram.com', TikTok: 'tiktok.com', Luma: 'lu.ma', Eventbrite: 'eventbrite.com', X: 'x.com', YouTube: 'youtube.com' };
const hostOf = (a: SwarmAgent) => { const n = siteLabel(a); return HOSTS[n] ?? a.host ?? (/^[\w-]+(\.[\w-]+)+$/.test(n) ? n : null); };
/** a title that is really a url or a bare host says nothing a person can read */
/** a raw handle: a word mixing letters and digits ("Jeff15321", "maya-singh6011"), or an @name */
const HANDLE = /@\w|\b(?=[\w-]*[a-z])(?=[\w-]*\d)[\w-]{4,}\b/i;
const looksLikeUrl = (s: string) => /^(https?:\/\/|www\.)|^[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(s.trim());
const ABSENT: ProfileState[] = ['notlinked', 'unconfirmed', 'none', 'unread'];
const TONE: Record<ProfileState, 'ok' | 'mem' | 'live' | 'no' | 'off'> = { read: 'ok', recalled: 'mem', reading: 'live', blocked: 'no', failed: 'no', unread: 'off', unconfirmed: 'off', notlinked: 'off', none: 'off' };

const Ico = ({ d }: { d: string }) => <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden><path d={d} /></svg>;

export function BuildPanel({ swarm, onSkip, leaving = false, title = 'Building your world' }: { swarm: Swarm | null; onSkip?: () => void; leaving?: boolean; title?: string }) {
  const picked = useRooms((s) => s.picked);
  const graph = useRooms((s) => s.graph);
  const me = graph ? graph.people[graph.meId] : null;
  const run = swarm?.run ?? null;
  const agents = swarm?.agents ?? [];

  // the run's own counters; before core sends them, the totals it already has
  const chips = useMemo(() => {
    const total = run?.toolCalls?.total ?? null;
    const c: { k: string; v: number; label: string; d: string; small?: string }[] = [];
    if (run?.modelCalls != null) c.push({ k: 'calls', v: run.modelCalls, label: 'calls', d: 'M10 2 4 10h5l-1 6 6-8H9z', small: run.callsPerSecond ? `${fmtRate(run.callsPerSecond)}/s` : undefined });
    if (total != null) c.push({ k: 'tools', v: total, label: 'tools', d: 'M11.5 3.5a3 3 0 0 0-4 4L3 12l2.9 2.9 4.5-4.5a3 3 0 0 0 4-4l-2 2-2-.8-.8-2z' });
    if (run?.pagesRead != null) c.push({ k: 'pages', v: run.pagesRead, label: 'pages', d: 'M5 2.5h5.5L13 5v10.5H5zM10.5 2.5V5H13' });
    if (run?.findings != null) c.push({ k: 'found', v: run.findings, label: 'findings', d: 'M8 13A5 5 0 1 0 8 3a5 5 0 0 0 0 10zM11.6 11.6 15 15' });
    if (!c.length && swarm) {
      const t = swarm.totals;
      c.push({ k: 'agents', v: t.agents, label: 'agents', d: 'M4 13a5 5 0 0 1 10 0M9 8a2.6 2.6 0 1 0 0-5.2A2.6 2.6 0 0 0 9 8z' });
      c.push({ k: 'sources', v: t.sources, label: 'sources', d: 'M5 2.5h5.5L13 5v10.5H5zM10.5 2.5V5H13' });
      if (t.people != null) c.push({ k: 'people', v: t.people, label: 'people', d: 'M2.5 14a4 4 0 0 1 8 0M6.5 8.5a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6z' });
      if (t.events != null) c.push({ k: 'events', v: t.events, label: 'events', d: 'M3 5h12v10H3zM3 8h12M6 3v3M12 3v3' });
    }
    return c;
  }, [run, swarm]);
  const slots = run?.inUse != null && run?.maxWidth != null ? { on: run.inUse, of: run.maxWidth } : null;

  // your profiles: core's statuses when it sends them, else what the run's own rows say
  const profiles: Profile[] = useMemo(() => {
    if (swarm?.profiles?.length) return panelProfiles(swarm.profiles);
    const own = ownProfiles(agents, { Devpost: picked?.devpost ?? me?.devpost, GitHub: picked?.github ?? me?.github, Instagram: me?.instagram });
    const by = (s: string) => own.find((p) => p.site === s);
    return ['LinkedIn', 'X', 'Instagram', 'TikTok', 'GitHub', 'Devpost'].map((s) => by(s) ?? { site: s as Profile['site'], host: HOSTS[s], state: 'none' as const, url: null });
  }, [swarm?.profiles, agents, picked, me]);

  // the viewer's own work: core marks agents on the people at an event they are at as ring 'event'
  const own = useMemo(() => agents.filter((a) => a.ring !== 'event'), [agents]);
  const evented = own.length < agents.length;

  // the sites being read for you, with their page counts (core's per-site counts when it sends them, unless
  // they also count the event ring's pages)
  const sites = useMemo(() => {
    const m = new Map<string, { name: string; host: string | null; n: number; live: boolean }>();
    for (const a of own) {
      const name = siteLabel(a);
      const s = m.get(name) ?? { name, host: hostOf(a), n: 0, live: false };
      if (a.status === 'done' || a.status === 'cached') s.n++;
      if (a.status === 'running' || a.status === 'extracting') s.live = true;
      m.set(name, s);
    }
    const by = evented ? null : swarm?.totals.bySite;
    if (by) for (const s of m.values()) { const v = Object.entries(by).find(([k]) => k.toLowerCase() === s.name.toLowerCase())?.[1]; if (v != null) s.n = v; }
    return [...m.values()].sort((a, b) => b.n - a.n).slice(0, 8);
  }, [own, evented, swarm?.totals.bySite]);

  // one line: the newest page being read for you, in words (an event-ring agent is never this line). A title
  // or search line only when it names no raw handle, else the site alone ("Reading Devpost"). Never a lane's
  // internals, a url or an "agent sources" bookkeeping row.
  const line = useMemo(() => {
    const live = [...own].reverse().filter((a) => a.status === 'running' || a.status === 'extracting');
    const say = (a: SwarmAgent): string | null => {
      const site = siteLabel(a);
      const generic = site !== 'Web' && !looksLikeUrl(site) ? `Reading ${site}` : null;
      const title = pageTitle(a);
      const lane = laneLine(cleanMsg(a.label));
      const ok = (t: string | null): t is string => !!t && !looksLikeUrl(t) && !HANDLE.test(t) && !/\bagents?\b|\blane\b|_|^(find|search|look|check|verify|get|work out)\b/i.test(t) && t.toLowerCase() !== site.toLowerCase();
      if (generic && ok(title)) return `${generic} · ${title}`;
      if (lane && ok(lane.replace(/^Searching\b.*?\bfor\s+/i, '')) && !/https?:/.test(lane)) return lane;
      return generic;
    };
    for (const a of live) { const l = say(a); if (l?.includes('·')) return l; }
    for (const a of live) { const l = say(a); if (l) return l; }
    return null;
  }, [own]);

  // one row of tiles in the ring's style: your profiles first (their page count when they have pages, else
  // their status in one word), then the other sites read for you, with their counts
  const tiles = useMemo(() => {
    const out: { site: string; host: string | null; n: number | null; word: string | null; dim: boolean; live: boolean }[] = [];
    const bySite = new Map(sites.map((x) => [x.name, x]));
    for (const p of profiles) {
      const absent = ABSENT.includes(p.state);
      // a profile core says is not yours keeps none of the site's pages (they are other people's)
      const s = absent && swarm?.profiles?.length ? null : bySite.get(p.site);
      bySite.delete(p.site);
      const t = tileStatus(s?.n ?? 0, !!s?.live, p.state);
      out.push({ site: p.site, host: p.host, n: t.n, word: t.word, dim: t.n == null && !s?.live && TONE[p.state] !== 'ok' && TONE[p.state] !== 'mem', live: !!s?.live });
    }
    for (const s of bySite.values()) if (s.n > 0) out.push({ site: s.name, host: s.host, n: s.n, word: null, dim: false, live: s.live });
    return out.slice(0, 10);
  }, [profiles, sites, swarm?.profiles]);
  // the people found so far, as their faces
  const found = useMemo(() => (graph ? Object.values(graph.people).filter((q) => q.id !== graph.meId && q.photoUrl) : []), [graph]);

  let i = 0;
  const st = () => ({ ['--i' as string]: i++ });
  return (
    <div className={`bp ${leaving ? 'leaving' : ''}`}>
      <h2 className="bp-t" style={st()}>{title}</h2>
      {chips.length > 0 && (
        <ul className="cp-chipstats bp-chips" style={st()} aria-label="This run so far">
          {chips.map((c) => <li key={c.k}><Ico d={c.d} /><b className="tnum"><Counter value={c.v} /></b><span>{c.label}{c.small ? ` · ${c.small}` : ''}</span></li>)}
          {slots && <li><Ico d="M3 4h12v4H3zM3 10h12v4H3zM6 6h.01M6 12h.01" /><b className="tnum">{slots.on}</b><span>/{slots.of} slots</span></li>}
        </ul>
      )}
      <p className="bp-now" style={st()} role="status">{line ? <><i className="dot live" />{line}</> : <span className="bp-quiet">{run?.inUse ? `${run.inUse} agents reading` : 'Waiting for pages'}</span>}</p>

      <TileRow label="Your profiles and the sites read" style={st()}>
        {tiles.map((t, k) => <LogoTile key={t.site} site={t.site} host={t.host} n={t.n} word={t.word} dim={t.dim} live={t.live} i={k} />)}
      </TileRow>
      {found.length > 0 && <div className="bp-found" style={st()}><Faces people={found} total={swarm?.totals.people ?? null} size={28} max={9} /></div>}
      {onSkip && <button type="button" className="bp-skip" style={st()} onClick={onSkip}>Skip ahead</button>}
    </div>
  );
}
