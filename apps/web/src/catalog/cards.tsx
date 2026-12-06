'use client';
import { Linked } from './mentions';
import { useEffect, useMemo, useRef, useState } from 'react';
import { visibleName } from '@/ui/format';
import type { Edge, NodeRef } from '@rooms/core';
import { sharedHistory, type PathStep, type SharedHistory } from '@rooms/core/src/graph';
import { useRooms } from '@/state/store';
import { eventTime, knows, pathBetween, nodeName } from '@/state/graph';
import { world } from '@/world/instance';
import { Avatar, SourceLink } from '@/ui/Avatar';
import { grabbable } from '@/ui/drag';
import { MessagePreview } from './MessagePreview';
import { pickChannel, type Draft } from './draft';
import { prefetchDraft } from '@/state/api';
import { LinkIcons, metaLine } from '@/ui/PersonMeta';
import { BrandMark } from '@/ui/brands';

const fmt = (iso: string | null, o: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }) => (iso ? new Date(iso).toLocaleDateString('en-CA', o) : '');
const P = (id: string): NodeRef => ({ kind: 'person', id });
const first = (n: string) => n.trim().split(/\s+/)[0] || n;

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
        {why && <div className="why"><Linked text={why} /></div>}
      </div>
    </div>
  );
}

/** a capped list's cap: one left over is shown, never folded into a lone "+1 more" */
export const capOf = (n: number, cap: number) => (n <= cap + 1 ? n : cap);

export function PeopleRow({ title, people, cap: cap0 = 4 }: { title?: string; people: { personId: string; reason: string; sourceUrl?: string }[]; cap?: number }) {
  const g = useRooms((s) => s.graph);
  const select = useRooms((s) => s.select);
  const [all, setAll] = useState(false);
  if (!g) return null;
  const list = people.filter((r) => g.people[r.personId]);
  const cap = capOf(list.length, cap0);
  const shown = all ? list : list.slice(0, cap);
  return (
    <div className="comp">
      {title && <div className="sect" style={{ marginTop: 6 }}>{title}</div>}
      {shown.map((r, i) => {
        const p = g.people[r.personId];
        if (!p) return null;
        return (
          <div key={r.personId} className="crow" style={{ animation: `ansin var(--spring-pop-ms) var(--spring-pop) ${i * 50}ms both` }} onPointerDown={grabbable(P(r.personId), () => { select(P(r.personId)); world()?.flyTo(P(r.personId)); })}>
            <Avatar name={p.name} photoUrl={p.photoUrl} size={36} />
            <div className="bd">
              <div className="nm">{p.name}</div>
              <div className="ev"><Linked text={r.reason} /></div>
            </div>
            {r.sourceUrl && <SourceLink url={r.sourceUrl} />}
          </div>
        );
      })}
      {list.length > cap && <More n={list.length - cap} open={all} onClick={() => setAll(!all)} />}
    </div>
  );
}

/** "+N more" that expands a capped list in place. */
export function More({ n, open, onClick }: { n: number; open: boolean; onClick: () => void }) {
  return <button className="more" onClick={onClick}>{open ? 'Show fewer' : `+${n} more`}</button>;
}

export function PathView({ from, to, given }: { from: string; to: string; given?: PathStep[] | null }) {
  const g = useRooms((s) => s.graph);
  const ix = useRooms((s) => s.index);
  const setHighlight = useRooms((s) => s.setHighlight);
  const steps = useMemo(() => {
    if (given) return given.filter((s) => s.personId !== from && g?.people[s.personId]);
    return g && ix ? pathBetween(g, ix, from, to, 4) : null;
  }, [g, ix, from, to, given]);
  useEffect(() => {
    if (!steps) return;
    const nodes = [P(from), ...steps.map((s) => P(s.personId))];
    const edges: Edge[] = steps.map((s, i) => ({ id: 'pv' + i, src: nodes[i], dst: nodes[i + 1], kind: 'teammate', evidence: s.evidence, sourceUrl: s.sourceUrl, confidence: 1, confirmed: false }));
    setHighlight({ nodes, edges });
  }, [steps, from, setHighlight]);
  if (!g) return null;
  if (!steps || !steps.length) return <div className="sub">No path within four hops yet.</div>;
  const chain = [from, ...steps.map((s) => s.personId)];
  return (
    <div className="c-path comp">
      {chain.map((id, i) => {
        const p = g.people[id];
        return (
          <div key={id} style={{ display: 'contents' }}>
            {i > 0 && (
              <div className="edge">
                <span title={steps[i - 1].evidence}>{steps[i - 1].evidence.replace(/\s+together\.?$/i, "")}</span>
              </div>
            )}
            <div className={`node ${id === g.meId ? 'you' : ''}`}>
              <Avatar name={p.name} photoUrl={p.photoUrl} size={40} refNode={P(id)} kind={id === g.meId ? 'me' : undefined} />
              {id === g.meId ? 'You' : p.name.split(' ')[0]}
            </div>
          </div>
        );
      })}
      <div className="path-src">{[...new Set(steps.map((s) => s.sourceUrl).filter(Boolean))].map((u) => <SourceLink key={u} url={u} />)}</div>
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
      <div className="title" style={{ fontSize: 'var(--t-md)' }}>{e.name}</div>
      <div className="ev-row">
        <div className="stack">{att.slice(0, 6).map((id) => <Avatar key={id} name={g.people[id].name} photoUrl={g.people[id].photoUrl} size={28} kind={known.has(id) ? 'known' : undefined} />)}</div>
        <span className="cnt">{k === att.length ? `${k} you know` : `${att.length} people · ${k} you know`}</span>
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
        <div className="title" style={{ fontSize: 'var(--t-md)' }}>{pl.name}</div>
        <div className="sub">{pl.address}</div>
        {onDoor && <button className="btn accent sm" style={{ marginTop: 10, height: 32 }} onClick={() => onDoor(company ? 'hired' : 'in')}>{company ? 'Who can get me hired here?' : 'Who can get me in?'}</button>}
      </div>
    </div>
  );
}

/**
 * The hero answer for one person: why them, the real history you share (every fact linked to its
 * page), the people you both know, the way in if you have never met, and a drafted message.
 */
export function IntroCard({ personId, why, history, path, draft: given, openDraft = false }: { personId: string; why?: string; history?: SharedHistory; path?: PathStep[] | null; draft?: { toId: string; aboutId: string | null; target: NodeRef; mode: 'in' | 'hired' | 'hi'; draft: Draft }; openDraft?: boolean }) {
  const g = useRooms((s) => s.graph);
  const ix = useRooms((s) => s.index);
  const select = useRooms((s) => s.select);
  // a question that asks for the intro (or an answer that came with its draft) opens straight onto the draft
  const [draft, setDraft] = useState(openDraft);
  const msgAt = useRef<HTMLDivElement>(null);
  useEffect(() => { if (draft) requestAnimationFrame(() => msgAt.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })); }, [draft]);
  const h = useMemo(() => history ?? (g ? sharedHistory(g, g.meId, personId) : null), [history, g, personId]);
  const steps = useMemo(() => (path !== undefined ? path : g && ix && h && !h.events.length ? pathBetween(g, ix, g.meId, personId, 3) : null), [path, g, ix, h, personId]);
  // the intro draft takes the server a few seconds: start it as the card appears, so the button opens it at once
  const sessionId = useRooms((s) => s.sessionId);
  const bridgeId = !given && steps && steps.length > 1 ? steps[0].personId : null;
  useEffect(() => {
    const b = bridgeId ? g?.people[bridgeId] : null;
    if (!b || !sessionId) return;
    prefetchDraft({ sessionId, toId: b.id, aboutId: personId, target: P(personId), mode: 'in', channel: pickChannel(b, 'in') });
  }, [bridgeId, sessionId, personId, g]);
  const p = g?.people[personId];
  if (!g || !ix || !p || !h) return null;
  const nm = first(p.name);
  const known = knows(g, ix).has(personId);
  const bridge = steps && steps.length > 1 ? g.people[steps[0].personId] : null;
  const say = why ?? (h.projects[0] ? `You built ${h.projects[0].title} together.` : h.lastSeen ? `You were both at ${h.lastSeen.name}.` : bridge ? `${first(bridge.name)} can introduce you.` : undefined);
  const mutual = h.mutual.filter((id) => g.people[id] && visibleName(g.people[id].name));
  return (
    <div className={`c-intro comp ${draft ? 'drafting' : ''}`}>
      <div className="ih">
        <Avatar name={p.name} photoUrl={p.photoUrl} size={64} refNode={P(personId)} kind={known ? 'known' : undefined} onClick={() => { select(P(personId)); world()?.flyTo(P(personId)); }} />
        <div className="bd">
          <div className="nm3" title={p.name}>{p.name}<LinkIcons p={p} max={4} /></div>
          {metaLine(p) && <div className="rl" title={metaLine(p)}>{metaLine(p)}</div>}
        </div>
      </div>
      {say && <div className="iwhy"><Linked text={say} /></div>}
      {h.events.length > 0 && (
        <div className="ifacts">
          {h.lastSeen && (
            <div className="ifact"><span>Last together</span><b>{h.lastSeen.name}</b>{fmt(h.lastSeen.startsAt, { month: 'short', year: 'numeric' }) && <em>{fmt(h.lastSeen.startsAt, { month: 'short', year: 'numeric' })}{h.lastSeen.placeName && h.lastSeen.placeName.length <= 22 && !/[&/@]|\b(and|at|x|corner of)\b|\b(st|ave|rd|blvd)\b.*\b(st|ave|rd|blvd)\b/i.test(h.lastSeen.placeName) ? ` · ${h.lastSeen.placeName}` : ''}</em>}</div>
          )}
          <div className="ifact"><span>Together</span><b>{h.events.length} event{h.events.length === 1 ? '' : 's'}</b></div>
        </div>
      )}
      {(h.events.length > 0 || h.projects.length > 0) && (
        <div className="chiprow">
          {h.events.slice(0, 5).map((e) => (
            <button key={e.eventId} className="hchip" title={e.name} onClick={() => { select({ kind: 'event', id: e.eventId }); world()?.flyTo({ kind: 'event', id: e.eventId }); }}><i className="mk-ev" />{e.name}</button>
          ))}
          {h.projects.slice(0, 4).map((pr) => <a key={pr.sourceUrl} className="hchip proj" href={pr.sourceUrl} target="_blank" rel="noreferrer" title={pr.title}>“{pr.title}”<span className="ext">↗</span></a>)}
        </div>
      )}
      {mutual.length > 0 && (
        <div className="imutual">
          <span className="stack">{mutual.slice(0, 7).map((id) => <Avatar key={id} name={g.people[id].name} photoUrl={g.people[id].photoUrl} size={26} refNode={P(id)} />)}</span>
          <span>{mutual.length} {mutual.length === 1 ? 'person' : 'people'} you both know{mutual.length <= 2 ? `: ${mutual.map((id) => first(g.people[id].name)).join(' and ')}` : ''}{h.eventMutual ? `, and ${h.eventMutual} you've both been at events with` : ''}</span>
        </div>
      )}
      {!h.events.length && (steps && steps.length ? <div className="ipath"><div className="sect">The way in</div><PathView from={g.meId} to={personId} given={steps} /></div> : <div className="sub">No shared rooms yet.</div>)}
      <div className="acts" style={{ marginTop: 12 }}>
        <button className="btn sm draft" onClick={() => setDraft(!draft)}>{!draft && <BrandMark site={given?.draft.channel ?? pickChannel(bridge ?? p, bridge ? 'in' : 'hi')} size={14} />}{draft ? 'Hide draft' : bridge ? `Ask ${first(bridge.name)} for an intro` : `Draft message to ${nm}`}</button>
        {(p.devpost || p.github) && <SourceLink url={p.devpost ? `https://devpost.com/${p.devpost}` : `https://github.com/${p.github}`} />}
      </div>
      {/* the agent's own draft when it wrote one (for an intro: to the bridge, about the person) */}
      <div ref={msgAt} />
      {draft && (given ? <MessagePreview toId={given.toId} aboutId={given.aboutId} target={given.target} mode={given.mode} initial={given.draft} /> : bridge ? <MessagePreview toId={bridge.id} aboutId={personId} target={P(personId)} mode="in" /> : <MessagePreview toId={personId} aboutId={null} target={P(personId)} mode="hi" />)}
    </div>
  );
}

/** Upcoming events, each with the people you know who are going. */
export function ScheduleCard({ title, items }: { title: string; items: { eventId: string; peopleIds: string[] }[] }) {
  const g = useRooms((s) => s.graph);
  const select = useRooms((s) => s.select);
  if (!g) return null;
  return (
    <div className="c-sched comp">
      {title && <div className="sect" style={{ marginTop: 2 }}>{title}</div>}
      {items.map((it, i) => {
        const e = g.events[it.eventId];
        if (!e) return null;
        const ppl = it.peopleIds.filter((id) => g.people[id]);
        const d = e.startsAt ? new Date(e.startsAt) : null;
        return (
          <div key={it.eventId} className="srow" style={{ animation: `ansin var(--spring-pop-ms) var(--spring-pop) ${i * 60}ms both` }} onPointerDown={grabbable({ kind: 'event', id: e.id }, () => { select({ kind: 'event', id: e.id }); world()?.flyTo({ kind: 'event', id: e.id }); })}>
            <div className="s-cal">{d ? <><small>{d.toLocaleDateString('en-CA', { month: 'short' })}</small><b>{d.getDate()}</b></> : <b>?</b>}</div>
            <div className="bd">
              <div className="nm" title={e.name}>{e.name}</div>
              <div className="ev">{e.placeId && g.places[e.placeId] ? g.places[e.placeId].name : e.kind === 'hackathon' ? 'Hackathon' : 'Event'}{ppl.length ? ` · ${ppl.length} you know going` : ''}</div>
              {ppl.length > 0 && <span className="stack" style={{ marginTop: 6 }}>{ppl.slice(0, 6).map((id) => <Avatar key={id} name={g.people[id].name} photoUrl={g.people[id].photoUrl} size={24} refNode={P(id)} />)}</span>}
            </div>
            <SourceLink url={e.url} />
          </div>
        );
      })}
    </div>
  );
}

export function Note({ text }: { text: string | null }) {
  return text ? <div className="note"><Linked text={text} /></div> : null;
}

/** The answer's words; a long one shows five lines and "Show more" (inside the card, never past it). */
export function Lead({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > 320;
  return (
    <>
      <div className={`lead ${long && !all ? 'clamp' : ''}`}><Linked text={text} /></div>
      {long && <button className="lnk lead-more" onClick={() => setAll(!all)}>{all ? 'Show less' : 'Show more'}</button>}
    </>
  );
}

interface ListItem { title: string; subtitle?: string | null; url?: string | null; nodes?: NodeRef[] }
/** A compact list from the agent ("What did people build at X?"): one or two lines a row, eight shown. */
export function ListBlock({ block }: { block: object }) {
  const b = block as { title?: string; items?: ListItem[]; more?: number };
  const [open, setOpen] = useState(false);
  const items = (Array.isArray(b.items) ? b.items : []).filter((x) => x && typeof x.title === 'string');
  if (!items.length) return null;
  const CAP = 8;
  const shown = open ? items : items.slice(0, CAP);
  const rest = items.length - shown.length + (typeof b.more === 'number' && b.more > 0 ? b.more : 0);
  return (
    <div className="c-list comp">
      {b.title && <div className="sect">{b.title}</div>}
      {shown.map((it, i) => {
        const go = () => { const n = it.nodes?.[0]; if (n) world()?.flyTo(n); };
        const body = <><b title={it.title}>{it.title}</b>{it.subtitle && <small title={it.subtitle}>{it.subtitle}</small>}</>;
        return it.url ? (
          <a key={i} className="lrow" href={it.url} target="_blank" rel="noreferrer" onMouseEnter={go}>{body}<span className="ext">↗</span></a>
        ) : (
          <button key={i} className="lrow" onClick={go} disabled={!it.nodes?.length}>{body}</button>
        );
      })}
      {(rest > 0 || open) && items.length > CAP && <button className="lnk lead-more" onClick={() => setOpen(!open)}>{open ? 'Show fewer' : `Show ${items.length - CAP} more`}</button>}
      {!open && rest > 0 && items.length <= CAP && <div className="sub">and {rest.toLocaleString('en-CA')} more</div>}
    </div>
  );
}

export { nodeName };
