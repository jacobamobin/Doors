'use client';
/** The card for a city event (one you have not been to): what, when, where, who hosts, and the two
 *  actions, "Who can get me in?" and "Add to my map". Same glass and place as a room's card. */
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { confirmAction, isFixture } from '@/state/api';
import { isAllDay, kindOf, urlKey, useCity, type CityEvent } from '@/state/city';
import { world } from '@/world/instance';
import { CoverHero, PostsSection } from './Posts';
import { AttendeesSection } from './Attendees';
import { CardTabs, HackathonSection, hasDetails, type CardTab } from './Hackathon';

const KIND: Record<string, string> = { hackathon: 'Hackathon', meetup: 'Meetup', workshop: 'Workshop', other: 'Event' };

export function fmtWhen(e: Pick<CityEvent, 'startsAt' | 'endsAt' | 'allDay'>) {
  const s = new Date(e.startsAt);
  const day = s.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  // a listing with only a date arrives as midnight: that is "All day", not "12:00 a.m."
  const midnight = !!e.allDay || (s.getHours() === 0 && s.getMinutes() === 0);
  const t = midnight ? '' : s.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  if (!e.endsAt) return t ? `${day} · ${t}` : `${day} · All day`;
  if (isAllDay(e) && Date.parse(e.endsAt) - s.getTime() <= 864e5) return `${day} · All day`;
  if (!t) return `${day} to ${new Date(e.endsAt).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}`;
  const en = new Date(e.endsAt);
  const sameDay = en.toDateString() === s.toDateString();
  return sameDay ? `${day} · ${t} to ${en.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' })}` : `${day} to ${en.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}`;
}

/** Is this city event one of the rooms in your graph yet? */
function useInGraph(e: CityEvent | null) {
  return useRooms((s) => {
    if (!s.graph || !e) return false;
    const k = urlKey(e.url);
    return Object.values(s.graph.events).some((g) => !!g.url && urlKey(g.url) === k);
  });
}

function AddButton({ e, inGraph }: { e: CityEvent; inGraph: boolean }) {
  const sessionId = useRooms((s) => s.sessionId);
  const added = useCity((s) => !!s.added[urlKey(e.url)]);
  const markAdded = useCity((s) => s.markAdded);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setState('idle'); setErr(null); }, [e.id]);
  const run = async () => {
    setState('busy');
    try {
      const r = !isFixture() && sessionId ? await confirmAction(sessionId, 'add_event', { url: e.url }) : { ok: true };
      if (r.ok) { markAdded(e.url); setState('idle'); }
      else { setState('failed'); setErr(r.error ?? 'That event could not be added.'); }
    } catch {
      setState('failed');
      setErr('That event could not be added.');
    }
  };
  if (e.mine) return null;
  if (added || inGraph) return <button className="btn on-map" disabled aria-disabled><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="m2.5 6.2 2.3 2.3 4.7-5" stroke="currentColor" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>On your map</button>;
  return (
    <>
      <button className="btn" disabled={state === 'busy'} onClick={run}>{state === 'busy' ? <><i className="spin" />Adding</> : state === 'failed' ? 'Try again' : 'Add to my map'}</button>
      {state === 'failed' && err && <div className="err" style={{ flexBasis: '100%' }}>{err}</div>}
    </>
  );
}

/** "Who can get me in?" asks about a room in your graph: until this event is one, it waits. */
function WhoButton({ e, inGraph, onAsk }: { e: CityEvent; inGraph: boolean; onAsk: () => void }) {
  const added = useCity((s) => !!s.added[urlKey(e.url)]);
  if (inGraph || e.mine) return <button className="btn accent" onClick={onAsk}>Who can get me in?</button>;
  if (added) return <button className="btn accent" disabled aria-disabled><i className="spin" />Reading this event…</button>;
  return <button className="btn accent" disabled aria-disabled title="Add it to your map first, then ask who can get you in">Who can get me in?</button>;
}

/** One line under the actions, only while the event is not on your map: once added it is gone. */
function WhoHint({ e }: { e: CityEvent }) {
  const added = useCity((s) => !!s.added[urlKey(e.url)]);
  if (added) return null;
  return <div className="cc-hint">Add it to your map to see who can get you in.</div>;
}

export function CityCard() {
  const open = useCity((s) => s.open);
  const openEvent = useCity((s) => s.openEvent);
  const selected = useRooms((s) => s.selected);
  const ask = useRooms((s) => s.ask);
  const last = useRef<CityEvent | null>(null);
  if (open) last.current = open;
  const e = open ?? last.current;
  const inGraphNow = useInGraph(e);
  // a room's card replaces this one
  useEffect(() => { if (selected && useCity.getState().open) openEvent(null); }, [selected, openEvent]);
  useEffect(() => {
    if (!open) return;
    const k = (ev: KeyboardEvent) => { if (ev.key === 'Escape') openEvent(null); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open, openEvent]);
  if (!e) return <div className="conn-card city-card glass off" />;
  const others = useCity.getState().events.filter((o) => o.id !== e.id && o.placeName && o.placeName === e.placeName && o.lat === e.lat && o.lng === e.lng);
  const upcoming = Date.parse(e.endsAt ?? e.startsAt) + (e.endsAt ? 0 : 864e5) >= Date.now();
  const site = e.source === 'luma' ? 'Luma' : 'Devpost';
  const inGraph = inGraphNow;
  const rich = hasDetails(e);
  // the head and actions stay put; only the panel under the tabs scrolls (never the whole card)
  const going = e.attendeeCount != null && e.attendeeCount > 0;
  const venue = others.length > 0 && (
    <>
      <div className="sect">Also at this venue · {others.length}</div>
      {others.slice(-6).reverse().map((o) => (
        <button key={o.id} className="cc-other" onClick={() => { openEvent(o); world()?.flyToCity(o.id, undefined, o); }}>
          <b>{o.name}</b><small>{new Date(o.startsAt).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' })}</small>
        </button>
      ))}
    </>
  );
  const where = [e.placeName, e.area].filter(Boolean).join(' · ');
  const hosts = e.hosts.length > 0 && <>{e.hosts.map((h, i) => <span key={h.name + i}>{i ? ', ' : ''}{h.url ? <a href={h.url} target="_blank" rel="noreferrer">{h.name}</a> : h.name}</span>)}</>;
  const desc = typeof e.description === 'string' ? e.description.trim() : '';
  // the same first tab as a room's card: what, when, where, who hosts, who is going
  const overview = (
    <>
      <dl className="cc-ov">
        <dt>When</dt><dd>{fmtWhen(e)}</dd>
        {where && <><dt>Where</dt><dd>{where}</dd></>}
        {hosts && <><dt>Hosts</dt><dd>{hosts}</dd></>}
        {e.attendeeCount != null && <><dt>{e.countLabel === 'registered' ? 'Registered' : 'Going'}</dt><dd>{e.attendeeCount.toLocaleString('en-CA')}{e.mine ? ' · you too' : ''}</dd></>}
        {e.tags.length > 0 && <><dt>Tags</dt><dd className="cc-tags">{e.tags.slice(0, 6).map((t) => <span key={t} className="tag">{t}</span>)}</dd></>}
      </dl>
      {desc && <p className="cc-desc">{desc}</p>}
      {!going && <AttendeesSection eventId={e.id} attendeeCount={e.attendeeCount} />}
      {venue}
    </>
  );
  const tabs: CardTab[] = rich ? [] : [
    { key: 'overview', label: 'Overview', body: overview },
    ...(going ? [{ key: 'people', label: 'People', n: e.attendeeCount, body: <AttendeesSection eventId={e.id} attendeeCount={e.attendeeCount} /> }] : []),
    ...(e.postCount > 0 ? [{ key: 'posts', label: 'Posts', n: e.postCount, body: <PostsSection eventId={e.id} count={e.postCount} cover={e.coverUrl ?? null} filter /> }] : []),
  ];
  const shape = rich || tabs.length > 1 ? 'hk-card' : 'flex-card';
  return (
    <div className={`conn-card city-card glass glass-strong card below ${shape} ${open ? '' : 'off'}`} key={e.id}>
      <button className="x" aria-label="Close" onClick={() => openEvent(null)}>
        <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
      <CoverHero src={e.coverUrl} />
      <div className="kicker">{KIND[kindOf(e)]} · {upcoming ? 'Coming up' : 'Past'}{e.mineLabel ? ` · ${e.mineLabel}` : e.mine ? ' · You were there' : ''}</div>
      <div className="title">{e.name}</div>
      <div className="sub">{fmtWhen(e)}</div>
      {where && <div className="sub">{where}</div>}
      {/* the hackathon tabs have no room for these: the head keeps them; otherwise Overview holds them */}
      {rich && (
        <>
          <div className="cc-facts">
            {hosts && <span>Hosted by {hosts}</span>}
            {e.attendeeCount != null && <span>{e.attendeeCount.toLocaleString('en-CA')} {e.countLabel ?? 'going'}</span>}
          </div>
          {e.tags.length > 0 && <div className="cc-tags">{e.tags.slice(0, 6).map((t) => <span key={t} className="tag">{t}</span>)}</div>}
        </>
      )}
      <div className="cc-acts">
        <WhoButton e={e} inGraph={inGraph} onAsk={() => { openEvent(null); ask(`Who can get me into ${e.name}?`); }} />
        <AddButton e={e} inGraph={inGraph} />
        <a className="hchip" href={e.url} target="_blank" rel="noreferrer">Open on {site}<span className="ext">↗</span></a>
        {!inGraph && !e.mine && <WhoHint e={e} />}
      </div>
      {rich ? <HackathonSection e={e} /> : <CardTabs tabs={tabs} />}
    </div>
  );
}
