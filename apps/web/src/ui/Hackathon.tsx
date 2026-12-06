'use client';
/**
 * The hackathon half of a city card: Overview (winners, prize tracks, sponsors), People (judges,
 * builders, who signed up), Projects (winners first, paged) and Posts, from
 * GET /api/events/:id/details. Only the panel under the tabs scrolls; the card's head stays put.
 */
import { afterChunk } from '@/state/chunk';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useRooms } from '@/state/store';
import { type CityEvent } from '@/state/city';
import { openPerson } from './openPerson';
import { AttendeesSection } from './Attendees';
import { PostsSection } from './Posts';

export interface Details {
  event: { id: string; name: string; url: string; startsAt: string; endsAt: string | null; allDay: boolean; placeName: string | null; lat: number | null; lng: number | null; registered: number | null; coverUrl: string | null };
  sponsors: { name: string; tier: string | null; url: string | null }[];
  judges: { personId: string | null; name: string; title: string | null }[];
  tracks: { name: string; prize: string | null }[];
  winners: { projectId: string; name: string; prize: string }[];
  projects: Project[];
  stats: { projects: number; people: number; registered: number | null };
}
export interface Project { id: string; name: string; tagline: string | null; url: string; builtWith: string[]; team: { personId: string; name: string }[]; prizes: string[] }

const PAGE = 40;
const cache = new Map<string, Details>();

const inflight = new Map<string, Promise<Details>>();
/** First page of an event's details, fetched once and shared (rooms are prefetched when the map is ready). */
export function details(id: string): Promise<Details> {
  const hit = cache.get(id);
  if (hit) return Promise.resolve(hit);
  let p = inflight.get(id);
  if (!p) {
    p = fetchDetails(id).then((r) => { cache.set(id, r); return r; }).finally(() => inflight.delete(id));
    inflight.set(id, p);
  }
  return p;
}
export const cachedDetails = (id: string) => cache.get(id) ?? null;
/** Enough to fill the tabs: projects, winners or a real judging panel (one listed judge is not). */
export const richEnough = (d: Details | null) => !!d && (d.stats.projects > 0 || d.winners.length > 0 || d.judges.length >= 3);
/** An event's details, or null while they load or when there are none. */
export function useDetails(id: string | null) {
  const [d, setD] = useState<Details | null>(() => (id ? cache.get(id) ?? null : null));
  useEffect(() => {
    if (!id) { setD(null); return; }
    setD(cache.get(id) ?? null);
    let live = true;
    details(id).then((r) => { if (live) setD(r); }).catch(() => {});
    return () => { live = false; };
  }, [id]);
  return d;
}

async function fetchDetails(id: string, offset = 0): Promise<Details> {
  await afterChunk(); // the world's chunk first
  const res = await fetch(`/api/events/${encodeURIComponent(id)}/details?limit=${PAGE}&offset=${offset}`);
  if (!res.ok) throw new Error(`details ${res.status}`);
  return (await res.json()) as Details;
}

/** Does this city event have a hackathon's details to show? */
export function hasDetails(e: CityEvent) {
  return (e.projectCount ?? 0) > 0 || (e.judgeCount ?? 0) > 0;
}

function PersonChip({ p, sub, role, at }: { p: { personId: string | null; name: string }; sub?: string | null; role?: string | null; at?: string | null }) {
  const inGraph = useRooms((s) => !!p.personId && !!s.graph?.people[p.personId]);
  return (
    <button className={`hk-person ${inGraph ? 'in' : ''}`} onClick={() => openPerson({ ...p, role: role ?? sub ?? null, at: at ?? null })} title={inGraph ? 'Show on the map' : `About ${p.name}`}>
      <b>{p.name}</b>{sub && <small>{sub}</small>}
    </button>
  );
}

type Tab = 'overview' | 'people' | 'projects' | 'posts';

/** What the tabs need to know about the event, from a city event or one of your rooms. */
export interface HackathonRef { id: string; attendeeCount: number | null; postCount: number; coverUrl?: string | null; projectCount?: number }

export function HackathonSection({ e, lead }: { e: HackathonRef | CityEvent; lead?: ReactNode }) {
  const [d, setD] = useState<Details | null>(() => cache.get(e.id) ?? null);
  const [err, setErr] = useState(false);
  const [tab, setTab] = useState<Tab>('overview');
  const [openProject, setOpenProject] = useState<string | null>(null);
  const [more, setMore] = useState<'idle' | 'busy'>('idle');
  useEffect(() => {
    setTab('overview'); setOpenProject(null); setErr(false);
    const hit = cache.get(e.id);
    setD(hit ?? null);
    if (hit) return;
    let live = true;
    details(e.id).then((r) => { if (live) setD(r); }).catch(() => { if (live) setErr(true); });
    return () => { live = false; };
  }, [e.id]);

  const loadMore = async () => {
    if (!d || more === 'busy') return;
    setMore('busy');
    try {
      const r = await fetchDetails(e.id, d.projects.length);
      const next = { ...d, projects: [...d.projects, ...r.projects.filter((p) => !d.projects.some((q) => q.id === p.id))] };
      cache.set(e.id, next);
      setD(next);
    } catch { /* the button stays for another try */ }
    setMore('idle');
  };

  const builders = useMemo(() => {
    if (!d) return [];
    const seen = new Map<string, { personId: string; name: string; n: number }>();
    for (const p of d.projects) for (const t of p.team) { const x = seen.get(t.personId) ?? { ...t, n: 0 }; x.n++; seen.set(t.personId, x); }
    return [...seen.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  }, [d]);

  const show = (id: string) => { setTab('projects'); setOpenProject(id); };
  const tabs: [Tab, string, number | null][] = [
    ['overview', 'Overview', null],
    ['people', 'People', d ? d.stats.people || null : null],
    ['projects', 'Projects', d ? d.stats.projects || null : e.projectCount ?? null],
    ['posts', 'Posts', e.postCount || null],
  ];

  return (
    <div className="hk">
      <div className="hk-tabs" role="tablist">
        {tabs.map(([t, label, n]) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {label}{n ? <small>{n.toLocaleString('en-CA')}</small> : null}
          </button>
        ))}
      </div>
      <div className="hk-panel" role="tabpanel">
        {err && <div className="cal-empty">The hackathon details could not be loaded. <button className="lnk" onClick={() => { setErr(false); fetchDetails(e.id).then((r) => { cache.set(e.id, r); setD(r); }).catch(() => setErr(true)); }}>Try again</button></div>}
        {!d && !err && tab !== 'posts' && (
          <div className="hk-wait">{[70, 90, 55, 80].map((w, i) => <div key={i} className="skel" style={{ width: `${w}%` }} />)}</div>
        )}
        {tab === 'overview' && lead}
        {d && tab === 'overview' && (
          <>
            <div className="hk-stats">
              <span><b>{d.stats.projects.toLocaleString('en-CA')}</b> projects</span>
              <span><b>{d.stats.people.toLocaleString('en-CA')}</b> builders</span>
              {d.stats.registered != null && <span><b>{d.stats.registered.toLocaleString('en-CA')}</b> registered</span>}
            </div>
            {d.winners.length > 0 && (
              <>
                <div className="sect">Winners</div>
                {rankWinners(d.winners).map((w) => (
                  <button key={w.projectId + w.prize} className="hk-win" onClick={() => show(w.projectId)}>
                    <span className="hk-trophy" aria-hidden>★</span><b>{w.name}</b><small>{w.prize}</small>
                  </button>
                ))}
              </>
            )}
            {d.tracks.length > 0 && (
              <>
                <div className="sect">Prize tracks · {d.tracks.length}</div>
                <div className="hk-tracks">{d.tracks.map((t) => <span key={t.name} className="tag" title={t.prize ?? undefined}>{t.name}</span>)}</div>
              </>
            )}
            {d.sponsors.length > 0 && <Sponsors list={d.sponsors} />}
            {!d.winners.length && !d.tracks.length && !d.sponsors.length && <div className="cal-empty">No winners, tracks or sponsors listed yet.</div>}
          </>
        )}
        {d && tab === 'people' && (
          <>
            {d.judges.length > 0 && (
              <>
                <div className="sect">Judges · {d.judges.length}</div>
                <div className="hk-people">{d.judges.map((j, i) => <PersonChip key={(j.personId ?? j.name) + i} p={j} sub={j.title} role={j.title ? `Judge · ${j.title}` : 'Judge'} at={d.event?.name} />)}</div>
              </>
            )}
            {builders.length > 0 && (
              <>
                <div className="sect">Builders · {d.stats.people.toLocaleString('en-CA')}</div>
                <div className="hk-people">{builders.slice(0, 60).map((b) => <PersonChip key={b.personId} p={b} sub={b.n > 1 ? `${b.n} projects` : null} role={`Built ${b.n} project${b.n === 1 ? '' : 's'} here`} at={d.event?.name} />)}</div>
              </>
            )}
            <AttendeesSection eventId={e.id} attendeeCount={e.attendeeCount} />
          </>
        )}
        {d && tab === 'projects' && (
          <>
            {d.projects.map((p) => <ProjectRow key={p.id} p={p} open={openProject === p.id} onToggle={() => setOpenProject(openProject === p.id ? null : p.id)} />)}
            {d.projects.length < d.stats.projects && (
              <button className="lnk att-more" disabled={more === 'busy'} onClick={loadMore}>{more === 'busy' ? 'Loading…' : `Show more (${(d.stats.projects - d.projects.length).toLocaleString('en-CA')} left)`}</button>
            )}
            {!d.projects.length && <div className="cal-empty">No projects listed yet.</div>}
          </>
        )}
        {tab === 'posts' && (e.postCount > 0 ? <PostsSection eventId={e.id} count={e.postCount} cover={e.coverUrl ?? null} filter /> : <div className="cal-empty">No posts found for this hackathon yet.</div>)}
      </div>
    </div>
  );
}

/** Overall / grand / first prizes first, then second, third, then the track prizes (order kept). */
function prizeRank(prize: string) {
  const p = prize.toLowerCase();
  if (/\b(grand|overall|best overall|1st|first)\b|first place|winner\b/.test(p) && !/\b(2nd|second|3rd|third)\b/.test(p)) return /\b(grand|overall)\b/.test(p) ? 0 : 1;
  if (/\b(2nd|second)\b|runner[- ]?up/.test(p)) return 2;
  if (/\b(3rd|third)\b/.test(p)) return 3;
  return 4;
}
export function rankWinners<T extends { prize: string }>(ws: T[]): T[] {
  return ws.map((w, i) => ({ w, i, r: prizeRank(w.prize) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.w);
}

function Sponsors({ list }: { list: Details['sponsors'] }) {
  const tiers = new Map<string, Details['sponsors']>();
  // sponsors with no tier go first, under no heading of their own
  for (const s of list) { const k = s.tier ?? ''; (tiers.get(k) ?? tiers.set(k, []).get(k)!).push(s); }
  return (
    <>
      <div className="sect">Sponsors · {list.length}</div>
      {[...tiers.entries()].sort((a, b) => Number(!!a[0]) - Number(!!b[0])).map(([tier, ss]) => (
        <div key={tier} className="hk-tier">
          {tiers.size > 1 && tier && <small>{tier}</small>}
          <div className="hk-tracks">{ss.map((s) => s.url ? <a key={s.name} className="tag" href={s.url} target="_blank" rel="noreferrer">{s.name}</a> : <span key={s.name} className="tag">{s.name}</span>)}</div>
        </div>
      ))}
    </>
  );
}

function ProjectRow({ p, open, onToggle }: { p: Project; open: boolean; onToggle: () => void }) {
  const won = p.prizes.length > 0;
  return (
    <div className={`hk-proj ${won ? 'won' : ''} ${open ? 'open' : ''}`} ref={(el) => { if (el && open) el.scrollIntoView({ block: 'nearest' }); }}>
      <button className="hk-proj-h" aria-expanded={open} onClick={onToggle}>
        <b>{won && <span className="hk-trophy" aria-hidden>★ </span>}{p.name}</b>
        {p.tagline && <small>{p.tagline}</small>}
      </button>
      {open && (
        <div className="hk-proj-b">
          {won && <div className="hk-prizes">{p.prizes.join(' · ')}</div>}
          {p.team.length > 0 && <div className="hk-people">{p.team.map((t) => <PersonChip key={t.personId} p={t} />)}</div>}
          {p.builtWith.length > 0 && <div className="hk-tracks">{p.builtWith.slice(0, 12).map((b) => <span key={b} className="tag">{b}</span>)}</div>}
          <a className="hchip" href={p.url} target="_blank" rel="noreferrer">Open on Devpost<span className="ext">↗</span></a>
        </div>
      )}
    </div>
  );
}

export interface CardTab { key: string; label: string; n?: number | null; body: ReactNode }
/** A card's sections as tabs (one section needs no tab bar); the panel scrolls, the card does not. */
export function CardTabs({ tabs }: { tabs: CardTab[] }) {
  const [tab, setTab] = useState(tabs[0]?.key ?? '');
  const cur = tabs.find((t) => t.key === tab) ?? tabs[0];
  if (!cur) return null;
  return (
    <div className="hk">
      {tabs.length > 1 && (
        <div className="hk-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.key} role="tab" aria-selected={t.key === cur.key} className={t.key === cur.key ? 'on' : ''} onClick={() => setTab(t.key)}>
              {t.label}{t.n ? <small>{t.n.toLocaleString('en-CA')}</small> : null}
            </button>
          ))}
        </div>
      )}
      <div className="hk-panel" role={tabs.length > 1 ? 'tabpanel' : undefined}>{cur.body}</div>
    </div>
  );
}
