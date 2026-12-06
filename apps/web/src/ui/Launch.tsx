'use client';
/**
 * The launch sequence: after a pick (and the onboarding slides), two full-screen white views of the run, then the
 * map. Nothing here advances on a timer: each view stays until the presenter clicks its button or presses → or
 * Space (← goes back a view, Esc or Skip jumps to the map). The agents keep working the whole time, so the
 * numbers, pages and faces keep growing while a view is up.
 *
 *   1. Agents: "Dispatching N agents" (N is the run's own width), the sites being read with what is being read
 *      there, the newest pages, the people found as their photos, and a few counts (each shown once it is above
 *      zero). The run starts at the pick, so this view usually opens well into it: what the agents already did is
 *      replayed in order at a faster pace (launchPace), then it follows the run live.
 *   2. Sources: the ring of what was read (SourceRings), with "Open my map".
 *
 * Every number comes from swarm/counts.ts, the same place every other screen reads them.
 *
 * The build is held (store.holdReady) while the views are up, then revealed; a world still building opens as it
 * is, and the companion's building panel shows the run until it is ready. Your photo is carried across each step
 * (the first view's photo to the ring's centre to your spot on the map). On a phone there is no ring view: the
 * first view's button opens the map.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { presenterKey, setHeld, vnow } from '@/state/presenter';
import { world } from '@/world/instance';
import { Counter } from './Panels';
import { DoorMark } from './Companion';
import { siteLabel, useLatestSwarm, type SwarmAgent } from './swarm/data';
import { outcome } from './swarm/Stage';
import { SourceRings } from './swarm/SourceRings';
import { useLaunches } from './swarm/Swarm';
import { ownPages, readSites, type ReadSite } from './swarm/counts';
import { useLifetimeCalls, useRun } from './swarm/useRun';
import { rowTitle } from './swarm/words';
import { paced } from './launchPace';
import { useImg } from './useImg';
import { SiteLogo } from './SiteLogo';
import { siteName } from './ring';
import { initials, portraitSrc } from '@/world/atlas';
import { ownProfiles, profilesFromServer, PROFILE_WORDS } from './profiles';
import './swarm/agents.css';

/** pages the agents read before this view opened are replayed in order over this long (launch sequence pacing) */
const REPLAY_MS = 3200;
/** your own profiles come in one by one, this far apart */
const PROFILE_STEP_MS = 220;
/** people found come in one by one, this far apart */
const FACE_STEP_MS = 140;
const FADE_MS = 650;
/** how many rows each list shows, and how many faces */
const SITE_ROWS = 6, PAGE_ROWS = 6, FACES = 18;

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const phone = () => typeof window !== 'undefined' && window.innerWidth <= 700;

type Stage = 'seq' | 'beat' | 'reveal';

/**
 * The centre photo hands over: a copy of your photo flies from where it is now (the first view's photo, or the
 * ring's centre) to where it lives next (the ring's centre, or your spot on the map), so it never jumps while one
 * screen fades into the next.
 */
const centreOf = (sel: string): { x: number; y: number; r: number } | null => {
  const b = document.querySelector(sel)?.getBoundingClientRect();
  if (!b || !b.width) return null;
  if (sel.includes('lx-you')) return { x: b.left + b.width / 2, y: b.top + b.height / 2, r: b.width / 2 };
  // the sources view: an 800-unit square drawn to fit, your photo at its centre (radius 58)
  return { x: b.left + b.width / 2, y: b.top + b.height / 2, r: (58 * Math.min(b.width, b.height)) / 800 };
};
const flyPhoto = (from: string, to: string | 'map') => {
  if (reduced()) return;
  const a = centreOf(from);
  if (!a) return;
  const s = useRooms.getState();
  const g = s.graph;
  const url = portraitSrc(s.picked?.photoUrl ?? (g ? g.people[g.meId]?.photoUrl : null) ?? null, 192);
  if (!url) return;
  let b: { x: number; y: number; r: number } | null = null;
  if (to !== 'map') b = centreOf(to);
  else {
    let at: { x: number; y: number } | null = null;
    try { at = g ? world()?.screenOf({ kind: 'person', id: g.meId }) ?? null : null; } catch { /* no map */ }
    // the camera may still be flying home: a spot clear of the companion
    b = at && at.x > 0 && at.y > 0 && at.x < innerWidth && at.y < innerHeight ? { x: at.x, y: at.y, r: 16 } : { x: (innerWidth + 440) / 2, y: innerHeight / 2, r: 16 };
  }
  if (!b) return;
  const el = document.createElement('div');
  el.className = 'ln-fly';
  el.setAttribute('aria-hidden', 'true');
  el.style.backgroundImage = `url("${url}")`;
  el.style.width = el.style.height = `${a.r * 2}px`;
  document.body.appendChild(el);
  const at = (p: { x: number; y: number; r: number }) => `translate(${p.x - a.r}px, ${p.y - a.r}px) scale(${p.r / a.r})`;
  const anim = el.animate(
    [{ transform: at(a), opacity: 1 }, { transform: at(b), opacity: 1, offset: 0.8 }, { transform: at(b), opacity: 0 }],
    { duration: 700, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
  );
  anim.onfinish = () => el.remove();
  setTimeout(() => el.remove(), 1200);
};

const cover = (on: boolean) => { try { world()?.setCovered(on); } catch { /* the map may not be up */ } };

export function Launch() {
  const phase = useRooms((s) => s.phase);
  const prev = useRef(phase);
  const [t0, setT0] = useState<number | null>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  // each view: on while it is up, fading out as the next one takes over
  const [seq, setSeq] = useState<'on' | 'out' | null>(null);
  const [beat, setBeat] = useState<'on' | 'out' | null>(null);
  const fade = (set: typeof setSeq) => { set((v) => (v === 'on' ? 'out' : v)); setTimeout(() => set((v) => (v === 'out' ? null : v)), FADE_MS + 60); };

  // a fresh pick starts it (a reopened session goes straight to the app)
  useEffect(() => {
    const p = prev.current;
    prev.current = phase;
    if (p === 'candidates' && phase === 'building') {
      setHeld(false);
      setT0(vnow());
      setStage('seq');
      setSeq('on');
      setBeat(null);
      useRooms.getState().holdReady(true);
      document.documentElement.classList.add('launching');
      cover(true);
    }
  }, [phase]);

  const reveal = () => {
    flyPhoto(document.querySelector('.lnb svg.sr') ? '.lnb svg.sr' : '.lx-you', 'map');
    setStage('reveal');
    fade(setSeq);
    fade(setBeat);
    // the map opens, ready or not: a world still building shows the building panel
    useRooms.getState().holdReady(false);
    cover(false);
    setTimeout(() => document.documentElement.classList.remove('launching'), FADE_MS + 250);
    setTimeout(() => { setStage(null); setT0(null); }, 1800);
  };
  // the presenter's step forward: the agents view to the sources view (on a phone, straight to the map), then the map
  const next = () => {
    if (stage === 'seq') {
      if (phone()) { reveal(); return; }
      setStage('beat');
      setBeat('on');
      // once the sources view is drawn, your photo flies from the first view to its centre
      requestAnimationFrame(() => requestAnimationFrame(() => flyPhoto('.lx-you', '.lnb svg.sr')));
      setTimeout(() => fade(setSeq), 120);
    } else if (stage === 'beat') reveal();
  };
  const back = () => {
    if (stage !== 'beat') return;
    setStage('seq');
    setSeq('on');
    fade(setBeat);
  };

  // presenter controls: → or Space steps on, ← steps back, Esc skips to the map
  useEffect(() => {
    if (stage !== 'seq' && stage !== 'beat') return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); reveal(); return; }
      if (!presenterKey(e)) return;
      // a focused button already answers Space with its own click
      if (e.key === ' ' && e.target instanceof HTMLButtonElement) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'ArrowLeft') back(); else next();
    };
    // capture, so the map under the cover never turns on ← / → (its own handler skips a handled key)
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  // leaving the app mid-sequence (a fresh start) clears it
  useEffect(() => {
    if ((phase !== 'enter' && phase !== 'candidates') || !stage) return;
    setStage(null); setT0(null); setSeq(null); setBeat(null);
    document.documentElement.classList.remove('launching');
    useRooms.getState().holdReady(false);
  }, [phase, stage]);

  return (
    <>
      {seq && t0 != null && <Sequence t0={t0} out={seq === 'out'} onNext={next} onSkip={reveal} />}
      {beat && <SourcesBeat out={beat === 'out'} onOpen={reveal} onBack={back} onSkip={reveal} />}
    </>
  );
}

/** The view's one way forward: a quiet button that also says which key does the same. */
function Continue({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="lx-next" onClick={onClick}>
      {label}
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d="M3 7h8m-3-3 3 3-3 3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
  );
}

function Top({ onSkip }: { onSkip: () => void }) {
  return (
    <header className="ln-top">
      <div className="ld-brand"><DoorMark size={18} />Doors</div>
      <button type="button" className="ln-skip" onClick={onSkip}>Skip <kbd>Esc</kbd></button>
    </header>
  );
}

interface Row { id: string; site: string; host: string | null; title: string; meta: string | null; live: boolean }
/** "A page on x.ca" reads as "Reading a page on x.ca"; a name or a title keeps its capital */
const lower = (s: string) => (/^(A|An|The)\s/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);
/** a page row in words: what it is, and what reading it brought */
const rowOf = (a: SwarmAgent): Row => {
  const live = a.status === 'running' || a.status === 'extracting';
  const t = rowTitle(a);
  return { id: a.id, site: siteLabel(a), host: a.host ?? null, title: live ? `Reading ${lower(t)}` : t, meta: live ? null : a.status === 'failed' ? 'Could not read' : outcome(a), live };
};

/** One site being read: its logo, what is being read there now (or was read last), and its page count. */
function SiteRow({ s }: { s: ReadSite }) {
  const now = s.pages.find((a) => a.status === 'running' || a.status === 'extracting');
  const last = now ?? [...s.pages].reverse().find((a) => a.status === 'done' || a.status === 'cached');
  const line = now ? `Reading ${lower(rowTitle(now))}` : last ? rowTitle(last) : s.own && s.own !== 'none' ? PROFILE_WORDS[s.own] : '';
  return (
    <li className="lx-row">
      <SiteLogo site={s.site} host={s.host} size={20} className="lx-plate" />
      <span className="lx-tx"><b>{siteName(s.site)}</b><span className="lx-line">{line}</span></span>
      {s.n > 0 ? <span className="lx-n tnum"><Counter value={s.n} /><small>{s.n === 1 ? s.unit.slice(0, -1) : s.unit}</small></span> : s.live > 0 ? <span className="lx-word">Reading</span> : null}
    </li>
  );
}

function PageRow({ r }: { r: Row }) {
  return (
    <li className="lx-row">
      <SiteLogo site={r.site} host={r.host} size={16} className="lx-plate sm" />
      <span className="lx-tx"><b>{r.title}</b>{r.host && <span className="lx-line">{r.host}</span>}</span>
      {r.meta && <span className="lx-word">{r.meta}</span>}
    </li>
  );
}

function FoundFace({ name, url }: { name: string; url: string }) {
  const src = useImg(portraitSrc(url, 128));
  return <span className="lx-face" title={name}>{src ? <img src={src} alt="" /> : initials(name)}</span>;
}

function Sequence({ t0, out, onNext, onSkip }: { t0: number; out: boolean; onNext: () => void; onSkip: () => void }) {
  const name = useRooms((s) => s.name);
  const graph = useRooms((s) => s.graph);
  const picked = useRooms((s) => s.picked);
  const swarm = useLatestSwarm();
  const { counts, fleet } = useRun(swarm);
  const lifetime = useLifetimeCalls();
  const still = useMemo(reduced, []);
  const small = useMemo(phone, []);
  const [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 160); return () => clearInterval(id); }, []);
  const now = vnow();
  const all = useMemo(() => ownPages(swarm?.agents ?? []), [swarm?.agents]);
  const run = swarm?.run;
  const over = run?.active === false && run?.startedAt != null && !run?.planned;

  // the pages the agents already read are replayed in order over REPLAY_MS; pages read from then on appear as they come
  const { at } = paced(t0, all.map((a) => a.id), now, REPLAY_MS);
  const shownN = still ? all.length : all.reduce((n, a) => n + ((at.get(a.id) ?? Infinity) <= now ? 1 : 0), 0);
  const shown = useMemo(() => (still ? all : all.filter((a) => (at.get(a.id) ?? Infinity) <= now)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [still, all, shownN]);

  // the sites, from the pages shown so far (the same rule as every other screen: counts.ts)
  const own = useMemo(() => {
    const me = graph ? graph.people[graph.meId] : null;
    return swarm?.profiles?.length ? profilesFromServer(swarm.profiles) : ownProfiles(swarm?.agents ?? [], { Devpost: picked?.devpost ?? me?.devpost, GitHub: picked?.github ?? me?.github, Instagram: me?.instagram });
  }, [swarm?.profiles, swarm?.agents, picked, graph]);
  // your own profiles come in one by one; the other sites as their pages arrive
  const profilesShown = still ? Infinity : 1 + Math.floor((now - t0 - 400) / PROFILE_STEP_MS);
  const sites = useMemo(() => {
    let k = 0;
    return readSites(shown, own, !!swarm?.profiles?.length, swarm?.totals.profilesRead).filter((s) => (s.own ? k++ < profilesShown : true));
  }, [shown, own, profilesShown, swarm?.profiles, swarm?.totals.profilesRead]);
  // the list keeps the order sites first appeared in, so rows never jump about as counts change
  const order = useRef<string[]>([]);
  for (const s of sites) if (!order.current.includes(s.site)) order.current.push(s.site);
  const siteRows = [...sites].sort((a, b) => order.current.indexOf(a.site) - order.current.indexOf(b.site));
  // the rows replay in order, but the numbers are the server's: never fewer than it has reported (counts.ts)
  const pagesN = Math.max(sites.reduce((n, s) => n + s.read, 0), counts.pages);
  const sitesN = Math.max(sites.filter((s) => s.n > 0).length, counts.sites);
  // the list's total is the stat above it: the rows shown plus "and N more" add up to the sites count
  const moreSites = sitesN - siteRows.slice(0, SITE_ROWS).filter((s) => s.n > 0).length;

  // the newest pages, turned over at a pace that can be read
  const latest = useRef<Row[]>([]);
  const turned = useRef(-Infinity);
  if (still || now - turned.current >= 800) { turned.current = now; latest.current = shown.slice(-PAGE_ROWS).reverse().map(rowOf); }

  // people found, as their photos arrive in the session's graph, one by one
  const found = useMemo(() => (graph ? Object.values(graph.people).filter((q) => q.id !== graph.meId && q.photoUrl) : []), [graph]);
  const firstFace = useRef<number | null>(null);
  if (found.length && firstFace.current == null) firstFace.current = now;
  const max = small ? 7 : FACES;
  const faceN = still ? found.length : firstFace.current == null ? 0 : Math.min(found.length, 1 + Math.floor((now - firstFace.current) / FACE_STEP_MS));
  const faces = found.slice(0, Math.min(max, faceN));
  // the count is the run's people found as the server reports it (never fewer than the faces on screen); faces follow as photos arrive
  const peopleN = Math.max(counts.people ?? 0, found.length);
  const you = useImg(portraitSrc(picked?.photoUrl ?? (graph ? graph.people[graph.meId]?.photoUrl ?? null : null), 192));

  const first = name.split(/\s+/)[0] || 'you';
  // the heading's number is the run's own width (its lanes): the number every screen calls "agents"
  const heading = over && counts.agents != null ? <><span className="tnum">{counts.agents}</span> agents read <span className="tnum">{pagesN}</span> {pagesN === 1 ? 'page' : 'pages'}</>
    : counts.agents != null ? <>Dispatching <span className="tnum">{counts.agents}</span> agents</>
    : over ? 'Your agents have finished' : 'Dispatching your agents';
  // a count is shown once it is above zero, never as a 0
  const cells = ([['pages read', pagesN], [sitesN === 1 ? 'site' : 'sites', sitesN], ['people found', peopleN], [counts.events === 1 ? 'event' : 'events', counts.events ?? 0]] as [string, number][]).filter(([, v]) => v > 0);

  return (
    <div className={`ln lx ${out ? 'out' : ''} ${still ? 'still' : ''}`} aria-label="Your agents are reading the public web">
      <Top onSkip={onSkip} />
      <div className="lx-body">
        <div className="lx-head">
          <span className="lx-you" aria-hidden>{you ? <img src={you} alt="" /> : initials(name || 'You')}</span>
          <h1>{heading}</h1>
          <p>{over ? 'They read' : 'Reading'} the public web for {first}, on an open model running on Canadian GPUs.{fleet?.mock ? ' Mock data.' : ''}</p>
        </div>
        {(cells.length > 0 || lifetime != null) && (
          <dl className="lx-counts" aria-label="This run so far">
            {cells.map(([k, v]) => <div key={k}><dd className="tnum"><Counter value={v} /></dd><dt>{k}</dt></div>)}
            {lifetime != null && <div className="all"><dd className="tnum">{lifetime.toLocaleString('en-CA')}</dd><dt>model calls by Doors agents, all time</dt></div>}
          </dl>
        )}
        <div className="lx-cols">
          <section className="lx-col" aria-label="Sites being read">
            <h2>Sources</h2>
            <ul>{siteRows.slice(0, SITE_ROWS).map((s) => <SiteRow key={s.site} s={s} />)}</ul>
            {moreSites > 0 && <p className="lx-more tnum">and {moreSites} more {moreSites === 1 ? 'site' : 'sites'}</p>}
            {siteRows.length === 0 && <p className="lx-quiet">Looking for your profiles</p>}
          </section>
          <section className="lx-col" aria-label="Pages read most recently">
            <h2>Latest pages</h2>
            <ul>{latest.current.map((r) => <PageRow key={r.id} r={r} />)}</ul>
            {latest.current.length === 0 && <p className="lx-quiet">Pages appear here as they are read</p>}
          </section>
        </div>
        <section className="lx-people" aria-label="People found">
          <h2>People found</h2>
          <div className="lx-faces">
            {faces.map((q) => <FoundFace key={q.id} name={q.name} url={q.photoUrl!} />)}
            {faces.length > 0 && peopleN > faces.length && <span className="lx-rest tnum">+{(peopleN - faces.length).toLocaleString('en-CA')}</span>}
            {faces.length === 0 && (peopleN > 0 ? <span className="lx-quiet tnum">{peopleN.toLocaleString('en-CA')} {peopleN === 1 ? 'person' : 'people'} found; faces appear as their photos load</span> : <span className="lx-quiet">Faces appear here as people are found</span>)}
          </div>
        </section>
      </div>
      <footer className="lx-foot"><Continue label={small ? 'Open my map' : 'What they read'} onClick={onNext} /></footer>
    </div>
  );
}

/**
 * The sources view as its own step between the agents view and the map: your photo stays centred while the rings
 * fill with what was read. It stays until "Open my map" (or → / Space).
 */
function SourcesBeat({ out, onOpen, onBack, onSkip }: { out: boolean; onOpen: () => void; onBack: () => void; onSkip: () => void }) {
  const swarm = useLatestSwarm();
  const agents = useMemo(() => swarm?.agents ?? [], [swarm?.agents]);
  const tracks = useLaunches(agents, true);
  const still = useMemo(reduced, []);
  // the same pages and sites the rings below draw, and every other screen counts (counts.ts)
  const { counts } = useRun(swarm);
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => { const id = setInterval(() => setNow(performance.now()), 160); return () => clearInterval(id); }, []);
  return (
    <div className={`ln lnb ${out ? 'out' : ''} ${still ? 'still' : ''}`} aria-label="What your agents read">
      <Top onSkip={onSkip} />
      <div className="lnb-body">
        <div className="ln-head">
          <h1>What your agents read</h1>
          <p><span className="tnum">{counts.pages.toLocaleString('en-CA')}</span> {counts.pages === 1 ? 'page' : 'pages'} from <span className="tnum">{counts.sites}</span> {counts.sites === 1 ? 'site' : 'sites'}.</p>
        </div>
        <div className="lnb-rings"><SourceRings agents={agents} tracks={tracks} now={still ? Infinity : now} profiles={swarm?.profiles} profilesRead={swarm?.totals.profilesRead} /></div>
      </div>
      <footer className="lx-foot">
        <button type="button" className="lx-back" onClick={onBack} aria-label="Back to the agents"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><path d="M11 7H3m3-3L3 7l3 3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
        <Continue label="Open my map" onClick={onOpen} />
      </footer>
    </div>
  );
}
