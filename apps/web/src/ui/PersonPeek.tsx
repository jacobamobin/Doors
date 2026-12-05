'use client';
/** The card for someone a card named who is not in your world yet: who they are (as that card knew
 *  them), their public posts, and the question to ask about them. Same glass and place as a room's card. */
import { useEffect, useRef } from 'react';
import { useRooms } from '@/state/store';
import { useCity } from '@/state/city';
import { Avatar } from './Avatar';
import { PersonPosts } from './Posts';
import { usePeek, type Peek } from './openPerson';

export function PersonPeek() {
  const p = usePeek((s) => s.p);
  const set = usePeek((s) => s.set);
  const selected = useRooms((s) => s.selected);
  const cityOpen = useCity((s) => !!s.open);
  const last = useRef<Peek | null>(null);
  if (p) last.current = p;
  const shown = p ?? last.current;
  // any other card replaces this one
  useEffect(() => { if (usePeek.getState().p && (selected || cityOpen)) set(null); }, [selected, cityOpen, set]);
  useEffect(() => {
    if (!p) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') set(null); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [p, set]);
  if (!shown) return <div className="conn-card peek-card glass off" />;
  const kicker = shown.at ? `At ${shown.at}` : 'Not in your world yet';
  return (
    <div className={`conn-card peek-card glass glass-strong card below ${p ? '' : 'off'}`} key={shown.personId ?? shown.name}>
      <button className="x" aria-label="Close" onClick={() => set(null)}>
        <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
      <div className="who-hd" style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <Avatar name={shown.name} photoUrl={null} size={52} kind="outside" />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="kicker who-k"><span title={kicker}>{kicker}</span></div>
          <div className="title">{shown.name}</div>
          {shown.role && <div className="sub one" title={shown.role}>{shown.role}</div>}
        </div>
      </div>
      {shown.personId && <PersonPosts personId={shown.personId} />}
      <button className="btn accent" style={{ marginTop: 12 }} onClick={() => { set(null); useRooms.getState().ask(shown.ask); }}>
        {shown.ask}
      </button>
    </div>
  );
}
