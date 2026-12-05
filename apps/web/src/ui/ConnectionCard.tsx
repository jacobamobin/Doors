'use client';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Edge, Graph, NodeRef } from '@rooms/core';
import { useRooms } from '@/state/store';
import { connectionsOf, eventTime, knows, nodeName, otherEnd, sharedEvents } from '@/state/graph';
import { world } from '@/world/instance';
import { Avatar, SourceLink } from './Avatar';
import { grabbable } from './drag';
import { More } from '@/catalog/cards';
import { CoverHero, PersonPosts, PostsSection } from './Posts';
import { AttendeesSection } from './Attendees';
import { details, HackathonSection, richEnough, useDetails } from './Hackathon';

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
      <SourceLink url={e.sourceUrl} />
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
  const pick = (r: NodeRef) => { select(r); if (r.kind !== 'person') world()?.flyTo(r); };
  const sub = (() => {
    if (n.kind === 'person') {
      const p = g.people[n.id];
      if (!p) return null;
      const shared = ix ? sharedEvents(g, ix, g.meId, n.id) : [];
      return (
        <div className="who-hd" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <Avatar name={p.name} photoUrl={p.photoUrl} size={52} refNode={n} kind={n.id === g.meId ? 'me' : data.known.has(n.id) ? 'known' : undefined} />
          <div style={{ minWidth: 0 }}>
            <div className="kicker">{n.id === g.meId ? 'You' : data.known.has(n.id) ? 'In your rooms' : p.publicRole ? p.publicRole : 'Via your network'}</div>
            <div className="title">{p.name}</div>
            <div className="sub">{p.headline}</div>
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
      {[...data.groups.entries()].map(([label, list], _i, all) => { const CAP = capFor(all.length); return (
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
  const roomTabs: RoomTab[] = ev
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
      {ev && rich ? (
        <HackathonSection e={{ id: n.id, attendeeCount: evAttendees, postCount: evPosts, coverUrl: ev.coverUrl ?? null }} lead={groupsView} />
      ) : ev ? (
        <RoomTabs tabs={roomTabs} />
      ) : groupsView}
    </div>
  );
}

interface RoomTab { key: string; label: string; n?: number | null; body: ReactNode }
/** A room's sections as tabs (one section needs no tab bar); the panel scrolls, the card does not. */
function RoomTabs({ tabs }: { tabs: RoomTab[] }) {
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
