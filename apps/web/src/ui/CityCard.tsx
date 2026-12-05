'use client';
/** The card for a city event (one you have not been to): what, when, where, who hosts, and the two
 *  actions, "Who can get me in?" and "Add to my map". Same glass and place as a room's card. */
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { confirmAction, isFixture } from '@/state/api';
import { kindOf, useCity, type CityEvent } from '@/state/city';
import { world } from '@/world/instance';
import { PostsSection } from './Posts';

const KIND: Record<string, string> = { hackathon: 'Hackathon', meetup: 'Meetup', workshop: 'Workshop', other: 'Event' };

export function fmtWhen(e: Pick<CityEvent, 'startsAt' | 'endsAt'>) {
  const s = new Date(e.startsAt);
  const day = s.toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  // a listing with only a date arrives as midnight: show the day alone
  const t = s.getHours() === 0 && s.getMinutes() === 0 ? '' : s.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' });
  if (!e.endsAt) return t ? `${day} · ${t}` : day;
  if (!t) return `${day} to ${new Date(e.endsAt).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}`;
  const en = new Date(e.endsAt);
  const sameDay = en.toDateString() === s.toDateString();
  return sameDay ? `${day} · ${t} to ${en.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' })}` : `${day} to ${en.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}`;
}

function AddButton({ e }: { e: CityEvent }) {
  const sessionId = useRooms((s) => s.sessionId);
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setState('idle'); setErr(null); }, [e.id]);
  const run = async () => {
    setState('busy');
    try {
      const r = !isFixture() && sessionId ? await confirmAction(sessionId, 'add_event', { url: e.url }) : { ok: true };
      setState(r.ok ? 'done' : 'failed');
      if (!r.ok) setErr(r.error ?? 'That event could not be added.');
    } catch {
      setState('failed');
      setErr('That event could not be added.');
    }
  };
  if (e.mine) return null;
  return (
    <>
      {state === 'done'
        ? <span className="yes">Added. It will rise as a room once its page is read.</span>
        : <button className="btn" disabled={state === 'busy'} onClick={run}>{state === 'busy' ? <><i className="spin" />Adding</> : state === 'failed' ? 'Try again' : 'Add to my map'}</button>}
      {state === 'failed' && err && <div className="err" style={{ flexBasis: '100%' }}>{err}</div>}
    </>
  );
}

export function CityCard() {
  const open = useCity((s) => s.open);
  const openEvent = useCity((s) => s.openEvent);
  const selected = useRooms((s) => s.selected);
  const ask = useRooms((s) => s.ask);
  const last = useRef<CityEvent | null>(null);
  if (open) last.current = open;
  const e = open ?? last.current;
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
  return (
    <div className={`conn-card city-card glass glass-strong card below ${open ? '' : 'off'}`} key={e.id}>
      <button className="x" aria-label="Close" onClick={() => openEvent(null)}>
        <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
      <div className="kicker">{KIND[kindOf(e)]} · {upcoming ? 'Coming up' : 'Past'}{e.mine ? ' · You were there' : ''}</div>
      <div className="title">{e.name}</div>
      <div className="sub">{fmtWhen(e)}</div>
      {e.placeName && <div className="sub">{e.placeName}</div>}
      <div className="cc-facts">
        {e.hosts.length > 0 && <span>Hosted by {e.hosts.map((h, i) => <span key={h.name + i}>{i ? ', ' : ''}{h.url ? <a href={h.url} target="_blank" rel="noreferrer">{h.name}</a> : h.name}</span>)}</span>}
        {e.attendeeCount != null && <span>{e.attendeeCount.toLocaleString('en-CA')} going</span>}
      </div>
      {e.tags.length > 0 && <div className="cc-tags">{e.tags.slice(0, 6).map((t) => <span key={t} className="tag">{t}</span>)}</div>}
      <div className="cc-acts">
        <button className="btn accent" onClick={() => { openEvent(null); ask(`Who can get me into ${e.name}?`); }}>Who can get me in?</button>
        <AddButton e={e} />
        <a className="hchip" href={e.url} target="_blank" rel="noreferrer">Open on {site}<span className="ext">↗</span></a>
      </div>
      <PostsSection eventId={e.id} count={e.postCount} />
      {others.length > 0 && (
        <>
          <div className="sect">Also at this venue · {others.length}</div>
          {others.slice(-6).reverse().map((o) => (
            <button key={o.id} className="cc-other" onClick={() => { openEvent(o); world()?.flyToCity(o.id); }}>
              <b>{o.name}</b><small>{new Date(o.startsAt).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' })}</small>
            </button>
          ))}
        </>
      )}
    </div>
  );
}
