'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Edge, Graph, NodeRef } from '@rooms/core';
import { useRooms } from '@/state/store';
import { connectionsOf, eventTime, knows, nodeName, otherEnd, sharedEvents } from '@/state/graph';
import { world } from '@/world/instance';
import { Avatar, SourceLink } from './Avatar';
import { grabbable } from './drag';
import { More, capOf } from '@/catalog/cards';
import { CoverHero, PersonPosts, PostsSection } from './Posts';
import { AttendeesSection } from './Attendees';
import { LinkIcons, metaLine } from './PersonMeta';
import { CardTabs, details, HackathonSection, richEnough, useDetails, type CardTab } from './Hackathon';
import { useLatestSwarm, type Swarm } from './swarm/data';
import { EvidenceQuote, type Quoted } from './Evidence';
import { usePersonView } from '@/state/person';

/** rows per group before "+N more"; tighter when several groups share the card */
const capFor = (groups: number) => (groups > 1 ? 4 : 6);

const KIND_LABEL: Record<string, string> = { teammate: 'Built together', attended: 'Was there', works_at: 'Works here', role_at: 'Public role', hosted: 'Hosted' };

function fmt(iso: string | null) {
  return iso ? new Date(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
}

function Row({ g, n, e, onPick }: { g: Graph; n: NodeRef; e: Edge; onPick: (n: NodeRef) => void }) {
  const p = n.kind === 'person' ? g.people[n.id] : null;
  return (
    <div className="crow" onPointerDown={grabbable(n, () => onPick(n))}>
      {p ? <Avatar name={p.name} photoUrl={p.photoUrl} size={30} /> : <i className={n.kind === 'event' ? 'mk-ev' : 'mk-pl'} style={{ margin: '0 10px' }} />}
      <div className="bd">
        <div className="nm">{nodeName(g, n)}</div>
        <div className="ev">{e.evidence}</div>
      </div>
      <EvidenceQuote e={e as unknown as Quoted} />
      <SourceLink url={e.sourceUrl} />
    </div>
  );
}

const hostOfUrl = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const pathOf = (u: string) => { try { const x = new URL(u); return decodeURIComponent(x.pathname.replace(/\/$/, '')) || '/'; } catch { return ''; } };

/**
 * Where a person was found: every public page that established one of their ties, with the agent's
 * word on it (read in this session, or recalled from store) when the swarm has that page.
 */
function FoundOn({ g, n, swarm }: { g: Graph; n: NodeRef; swarm: Swarm | null }) {
  const pages = useMemo(() => {
    const by = new Map<string, number>();
    for (const e of connectionsOf(g, n)) if (e.sourceUrl) by.set(e.sourceUrl, (by.get(e.sourceUrl) ?? 0) + 1);
    return [...by].sort((a, b) => b[1] - a[1]);
  }, [g, n]);
  const [all, setAll] = useState(false);
  if (!pages.length) return null;
  const hosts = [...new Set(pages.map(([u]) => hostOfUrl(u)))];
  const agentFor = (u: string) => swarm?.agents.find((a) => a.url === u) ?? null;
  const shown = all ? pages : pages.slice(0, capOf(pages.length, 4));
  return (
    <div className="found-on">
      <div className="sect">Found on · {pages.length} page{pages.length === 1 ? '' : 's'}</div>
      {shown.map(([u, k]) => {
        const h = hostOfUrl(u), a = agentFor(u);
        return (
          <a key={u} className="fo-row" href={u} target="_blank" rel="noreferrer" title={u}>
            <span className="dchip light"><i>{h.charAt(0).toUpperCase()}</i><span>{h}</span></span>
            <span className="fo-p">{pathOf(u)}</span>
            <span className="fo-m">{a?.status === 'cached' ? <><em className="sw-mem">fetched</em> </> : a ? 'read now · ' : ''}{k} tie{k === 1 ? '' : 's'}</span>
          </a>
        );
      })}
      {pages.length > capOf(pages.length, 4) && <More n={pages.length - 4} open={all} onClick={() => setAll(!all)} />}
    </div>
  );
}

export function ConnectionCard() {
  const sel = useRooms((s) => s.selected);
  const g = useRooms((s) => s.graph);
  const ix = useRooms((s) => s.index);
  const phase = useRooms((s) => s.phase);
  const select = useRooms((s) => s.select);
  const ask = useRooms((s) => s.ask);
  const swarm = useLatestSwarm();
  const pv = usePersonView((s) => s.id);
  const [open, setOpen] = useState<string | null>(null);
  const last = useRef<NodeRef | null>(null);
  if (sel) last.current = sel;
  const n = sel ?? last.current; // hold the previous card while it animates out
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && select(null);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [select]);

  const nkey = n ? n.kind + n.id : '';
  useEffect(() => setOpen(null), [nkey]);
  // your hackathon rooms carry the same tabs as a city hackathon: details are fetched ahead, once the
  // map is ready, so a room's card opens complete
  const hackIds = useMemo(() => (g ? Object.values(g.events).filter((e) => e.kind === 'hackathon').map((e) => e.id) : []), [g]);
  useEffect(() => { if (phase === 'ready') for (const id of hackIds) void details(id).catch(() => {}); }, [phase, hackIds]);
  const det = useDetails(n?.kind === 'event' && hackIds.includes(n.id) ? n.id : null);
  const rich = n?.kind === 'event' && richEnough(det);
  const data = useMemo(() => {
    if (!g || !ix || !n) return null;
    const conns = connectionsOf(g, n);
    const groups = new Map<string, { n: NodeRef; e: Edge }[]>();
    const seen = new Set<string>();
    for (const e of conns) {
      const o = otherEnd(e, n);
      const key = o.kind + o.id + e.kind;
      if (seen.has(key)) continue;
      seen.add(key);
      const label = o.kind === 'event' ? 'Events' : o.kind === 'place' ? 'Places' : KIND_LABEL[e.kind] ?? 'People';
      (groups.get(label) ?? groups.set(label, []).get(label)!).push({ n: o, e });
    }
    for (const list of groups.values())
      list.sort((a, b) => (b.n.kind === 'event' ? eventTime(g, b.n.id) || 0 : 0) - (a.n.kind === 'event' ? eventTime(g, a.n.id) || 0 : 0));
    const known = knows(g, ix);
    return { groups, known };
  }, [g, ix, n]);

  if (!g || !n || !data) return <div className="conn-card glass off" />;
  // a person with their page open in the companion has no floating card
  if (n.kind === 'person' && pv === n.id) return <div className="conn-card glass off" />;
  const pick = (r: NodeRef) => { select(r); if (r.kind !== 'person') world()?.flyTo(r); };
  const sub = (() => {
    if (n.kind === 'person') {
      const p = g.people[n.id];
      if (!p) return null;
      const shared = ix ? sharedEvents(g, ix, g.meId, n.id) : [];
      return (
        <div className="who-hd" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <Avatar name={p.name} photoUrl={p.photoUrl} size={52} refNode={n} kind={n.id === g.meId ? 'me' : data.known.has(n.id) ? 'known' : undefined} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="kicker who-k"><span>{n.id === g.meId ? 'You' : data.known.has(n.id) ? 'In your rooms' : p.publicRole && !metaLine(p).includes(p.publicRole) ? p.publicRole : 'Via your network'}</span><LinkIcons p={p} /></div>
            <div className="title">{p.name}</div>
            {metaLine(p) && <div className="sub one" title={metaLine(p)}>{metaLine(p)}</div>}
            {n.id !== g.meId && shared.length > 0 && (
              <div className="sub" style={{ color: 'var(--accent-ink)', marginTop: 2 }}>{shared.length} room{shared.length === 1 ? '' : 's'} together · last at {g.events[shared[0]]?.name}</div>
            )}
          </div>
        </div>
      );
    }
    if (n.kind === 'event') {
      const e = g.events[n.id];
      return (
        <div>
          <CoverHero src={e.coverUrl} />
          <div className="kicker">{e.kind === 'hackathon' ? 'Hackathon' : e.kind === 'meetup' ? 'Meetup' : 'Event'} · {fmt(e.startsAt)}</div>
          <div className="title">{e.name}</div>
          <div className="sub">{e.placeId && g.places[e.placeId] ? g.places[e.placeId].name : ''}</div>
          <div style={{ marginTop: 8 }}><SourceLink url={e.url} /></div>
        </div>
      );
    }
    const p = g.places[n.id];
    const company = /company|office|startup/i.test(p.kind);
    const q = company ? `Who can get me hired at ${p.name}?` : `Who can get me into ${p.name}?`;
    return (
      <div>
        <div className="kicker" style={{ textTransform: 'capitalize' }}>{p.kind}</div>
        <div className="title">{p.name}</div>
        <div className="sub">{p.address}</div>
        <button className="btn accent" style={{ marginTop: 12 }} onClick={() => { select(null); ask(q); }}>
          {company ? 'Who can get me hired here?' : 'Who can get me in?'}
        </button>
      </div>
    );
  })();
  const groupsView = (
    <>
      {[...data.groups.entries()].map(([label, list], _i, all) => { const CAP = capOf(list.length, capFor(all.length)); return (
        <div key={label}>
          <div className="sect">{label} · {list.length}</div>
          {list.slice(0, open === label ? 40 : CAP).map(({ n: o, e }) => <Row key={o.kind + o.id + e.id} g={g} n={o} e={e} onPick={pick} />)}
          {list.length > CAP && <More n={Math.min(40, list.length) - CAP} open={open === label} onClick={() => setOpen(open === label ? null : label)} />}
        </div>
      ); })}
      {data.groups.size === 0 && <div className="sub" style={{ marginTop: 12 }}>No connections found yet.</div>}
    </>
  );
  // a room's card keeps its head and actions in place; only the panel under its tabs scrolls
  const ev = n.kind === 'event' ? g.events[n.id] : null;
  const evAttendees = ev ? (ev as { attendeeCount?: number | null }).attendeeCount ?? null : null;
  const evPosts = ev ? (ev as { postCount?: number }).postCount ?? 0 : 0;
  const roomTabs: CardTab[] = ev
    ? [
        { key: 'overview', label: 'Overview', body: <>{groupsView}{!(evAttendees && evAttendees > 0) && <AttendeesSection eventId={n.id} attendeeCount={evAttendees} />}</> },
        ...(evAttendees && evAttendees > 0 ? [{ key: 'people', label: 'People', n: evAttendees, body: <AttendeesSection eventId={n.id} attendeeCount={evAttendees} /> }] : []),
        ...(evPosts > 0 ? [{ key: 'posts', label: 'Posts', n: evPosts, body: <PostsSection eventId={n.id} count={evPosts} cover={ev.coverUrl ?? null} filter /> }] : []),
      ]
    : [];
  const shape = ev ? (rich || roomTabs.length > 1 ? 'hk-card' : 'flex-card') : '';
  return (
    <div className={`conn-card glass glass-strong card ${shape} ${sel ? '' : 'off'} ${phase === 'ready' ? 'below' : 'below'}`} key={n.kind + n.id}>
      <button className="x" aria-label="Close" onClick={() => select(null)}>
        <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
      {sub}
      {n.kind === 'person' && g.people[n.id] && <PersonPosts personId={n.id} />}
      {n.kind === 'person' && g.people[n.id] && <FoundOn g={g} n={n} swarm={swarm} />}
      {ev && rich ? (
        <HackathonSection e={{ id: n.id, attendeeCount: evAttendees, postCount: evPosts, coverUrl: ev.coverUrl ?? null }} lead={groupsView} />
      ) : ev ? (
        <CardTabs tabs={roomTabs} />
      ) : groupsView}
    </div>
  );
}
