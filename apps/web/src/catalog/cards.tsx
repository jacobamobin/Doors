'use client';
import { useEffect, useMemo, useState } from 'react';
import type { Edge, NodeRef } from '@rooms/core';
import { sharedHistory } from '@rooms/core/src/graph';
import { useRooms } from '@/state/store';
import { eventTime, knows, pathBetween, nodeName } from '@/state/graph';
import { world } from '@/world/instance';
import { Avatar, SourceLink } from '@/ui/Avatar';
import { grabbable } from '@/ui/drag';
import { MessagePreview } from './MessagePreview';

const fmt = (iso: string | null, o: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }) => (iso ? new Date(iso).toLocaleDateString('en-CA', o) : '');
const P = (id: string): NodeRef => ({ kind: 'person', id });

export function PersonCard({ personId, why }: { personId: string; why?: string }) {
  const g = useRooms((s) => s.graph);
  const ix = useRooms((s) => s.index);
  const select = useRooms((s) => s.select);
  const p = g?.people[personId];
  if (!g || !ix || !p) return null;
  const known = knows(g, ix).has(personId);
  return (
    <div className="c-person">
      <Avatar name={p.name} photoUrl={p.photoUrl} size={44} refNode={P(personId)} kind={known ? 'known' : undefined} onClick={() => select(P(personId))} />
      <div className="bd">
        <div className="nm2">{p.name}</div>
        <div className="rl">{p.publicRole ?? p.headline}</div>
        {why && <div className="why">{why}</div>}
      </div>
    </div>
  );
}

export function PeopleRow({ title, people }: { title?: string; people: { personId: string; reason: string; sourceUrl?: string }[] }) {
  const g = useRooms((s) => s.graph);
  const select = useRooms((s) => s.select);
  if (!g) return null;
  return (
    <div className="comp">
      {title && <div className="sect" style={{ marginTop: 6 }}>{title}</div>}
      {people.map((r, i) => {
        const p = g.people[r.personId];
        if (!p) return null;
        return (
          <div key={r.personId} className="crow" style={{ animation: `ansin var(--spring-pop-ms) var(--spring-pop) ${i * 50}ms both` }} onPointerDown={grabbable(P(r.personId), () => { select(P(r.personId)); world()?.flyTo(P(r.personId)); })}>
            <Avatar name={p.name} photoUrl={p.photoUrl} size={36} />
            <div className="bd">
              <div className="nm">{p.name}</div>
              <div className="ev">{r.reason}</div>
            </div>
            {r.sourceUrl && <SourceLink url={r.sourceUrl} />}
          </div>
        );
      })}
    </div>
  );
}

export function PathView({ from, to }: { from: string; to: string }) {
  const g = useRooms((s) => s.graph);
  const ix = useRooms((s) => s.index);
  const setHighlight = useRooms((s) => s.setHighlight);
  const steps = useMemo(() => (g && ix ? pathBetween(g, ix, from, to, 4) : null), [g, ix, from, to]);
  useEffect(() => {
    if (!steps) return;
    const nodes = [P(from), ...steps.map((s) => P(s.personId))];
    const edges: Edge[] = steps.map((s, i) => ({ id: 'pv' + i, src: nodes[i], dst: nodes[i + 1], kind: 'teammate', evidence: s.evidence, sourceUrl: s.sourceUrl, confidence: 1, confirmed: false }));
    setHighlight({ nodes, edges });
  }, [steps, from, setHighlight]);
  if (!g) return null;
  if (!steps) return <div className="sub">No path within four hops yet.</div>;
  const chain = [from, ...steps.map((s) => s.personId)];
  return (
    <div className="c-path comp">
      {chain.map((id, i) => {
        const p = g.people[id];
        return (
          <div key={id} style={{ display: 'contents' }}>
            {i > 0 && (
              <div className="edge">
                <span>{steps[i - 1].evidence}</span>
              </div>
            )}
            <div className={`node ${id === g.meId ? 'you' : ''}`}>
              <Avatar name={p.name} photoUrl={p.photoUrl} size={40} refNode={P(id)} kind={id === g.meId ? 'me' : undefined} />
              {id === g.meId ? 'You' : p.name.split(' ')[0]}
            </div>
          </div>
        );
      })}
      <div className="path-src">{steps.map((s, i) => <SourceLink key={i} url={s.sourceUrl} />)}</div>
    </div>
  );
}

export function EventCard({ eventId }: { eventId: string }) {
  const g = useRooms((s) => s.graph);
  const ix = useRooms((s) => s.index);
  const select = useRooms((s) => s.select);
  const e = g?.events[eventId];
  if (!g || !ix || !e) return null;
  const att = [...(ix.attendees.get(eventId) ?? [])].filter((id) => id !== g.meId);
  const known = knows(g, ix);
  const k = att.filter((id) => known.has(id)).length;
  const upcoming = eventTime(g, eventId) > Date.now();
  return (
    <div className="c-event comp" onPointerDown={grabbable({ kind: 'event', id: eventId }, () => { select({ kind: 'event', id: eventId }); world()?.flyTo({ kind: 'event', id: eventId }); })}>
      <div className="kicker">{upcoming ? 'Upcoming · ' : ''}{fmt(e.startsAt, { weekday: 'short', month: 'short', day: 'numeric' })}{e.placeId && g.places[e.placeId] ? ` · ${g.places[e.placeId].name}` : ''}</div>
      <div className="title" style={{ fontSize: 16 }}>{e.name}</div>
      <div className="ev-row">
        <div className="stack">{att.slice(0, 6).map((id) => <Avatar key={id} name={g.people[id].name} photoUrl={g.people[id].photoUrl} size={28} kind={known.has(id) ? 'known' : undefined} />)}</div>
        <span className="cnt">{att.length} people · {k} you know</span>
        <SourceLink url={e.url} />
      </div>
    </div>
  );
}

export function PlaceCard({ placeId, onDoor }: { placeId: string; onDoor?: (mode: 'in' | 'hired') => void }) {
  const g = useRooms((s) => s.graph);
  const pl = g?.places[placeId];
  if (!g || !pl) return null;
  const company = /company|office|startup|employer/i.test(pl.kind);
  return (
    <div className="c-place comp">
      <div className="thumb" aria-hidden><i className="mk-pl" style={{ background: '#fff' }} /></div>
      <div className="bd">
        <div className="kicker" style={{ textTransform: 'capitalize' }}>{pl.kind}</div>
        <div className="title" style={{ fontSize: 16 }}>{pl.name}</div>
        <div className="sub">{pl.address}</div>
        {onDoor && <button className="btn accent sm" style={{ marginTop: 10, height: 32, fontSize: 13 }} onClick={() => onDoor(company ? 'hired' : 'in')}>{company ? 'Who can get me hired here?' : 'Who can get me in?'}</button>}
      </div>
    </div>
  );
}

/** The default answer for a single person: why them, real shared history, and the way to reach them. */
export function IntroCard({ personId }: { personId: string }) {
  const g = useRooms((s) => s.graph);
  const ix = useRooms((s) => s.index);
  const [draft, setDraft] = useState(false);
  const h = useMemo(() => (g ? sharedHistory(g, g.meId, personId) : null), [g, personId]);
  const steps = useMemo(() => (g && ix && h && !h.events.length ? pathBetween(g, ix, g.meId, personId, 3) : null), [g, ix, h, personId]);
  const p = g?.people[personId];
  if (!g || !p || !h) return null;
  const first = p.name.split(' ')[0];
  return (
    <div className="comp">
      <PersonCard personId={personId} why={h.projects[0] ? `You built ${h.projects[0].title} together.` : h.lastSeen ? `You were both at ${h.lastSeen.name}.` : steps ? `Reachable through ${g.people[steps[0].personId]?.name.split(' ')[0]}.` : undefined} />
      {h.events.length > 0 ? (
        <div className="hist">
          {h.lastSeen && <div className="hist-line"><b>Last together:</b> {h.lastSeen.name}, {fmt(h.lastSeen.startsAt, { month: 'short', day: 'numeric' })}{h.lastSeen.placeName ? ` at ${h.lastSeen.placeName}` : ''}</div>}
          <div className="hist-line"><b>{h.events.length} room{h.events.length === 1 ? '' : 's'} together</b>{h.totalHours ? `, about ${Math.round(h.totalHours)} hours` : ''}</div>
          <div className="chiprow">
            {h.events.map((e) => (
              <button key={e.eventId} className="hchip" onClick={() => world()?.flyTo({ kind: 'event', id: e.eventId })}><i className="mk-ev" />{e.name}</button>
            ))}
            {h.projects.map((pr) => <a key={pr.sourceUrl} className="hchip" href={pr.sourceUrl} target="_blank" rel="noreferrer">“{pr.title}”</a>)}
          </div>
          {h.mutual.length > 0 && (
            <div className="hist-line" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="stack">{h.mutual.slice(0, 6).map((id) => g.people[id] && <Avatar key={id} name={g.people[id].name} photoUrl={g.people[id].photoUrl} size={24} />)}</span>
              {h.mutual.length} mutual
            </div>
          )}
        </div>
      ) : (
        <div className="hist"><div className="hist-line">No shared rooms yet{steps ? '. The way in:' : '.'}</div>{steps && <PathView from={g.meId} to={personId} />}</div>
      )}
      <div className="acts" style={{ marginTop: 10 }}>
        <button className="btn sm" onClick={() => setDraft(!draft)}>{draft ? 'Hide draft' : `Draft message to ${first}`}</button>
        {(p.devpost || p.github) && <SourceLink url={p.devpost ? `https://devpost.com/${p.devpost}` : `https://github.com/${p.github}`} />}
      </div>
      {draft && <MessagePreview toId={personId} aboutId={null} target={P(personId)} mode="hi" />}
    </div>
  );
}

export function Lead({ text }: { text: string }) {
  return <div className="lead">{text}</div>;
}

export { nodeName };
