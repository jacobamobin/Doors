'use client';
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { STAN_HQ } from '@/world/projection';
import { Avatar, hostOf } from './Avatar';
import { plain } from './format';
import { DoorMark } from './Companion';

function locate(): Promise<{ lat: number; lng: number }> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(STAN_HQ);
    const done = setTimeout(() => resolve(STAN_HQ), 4000);
    navigator.geolocation.getCurrentPosition(
      (p) => { clearTimeout(done); resolve({ lat: p.coords.latitude, lng: p.coords.longitude }); },
      () => { clearTimeout(done); resolve(STAN_HQ); },
      { timeout: 3500, maximumAge: 600_000 },
    );
  });
}

export function EntryScreen() {
  const phase = useRooms((s) => s.phase);
  const error = useRooms((s) => s.error);
  const start = useRooms((s) => s.start);
  const [name, setName] = useState('');
  const [useLoc, setUseLoc] = useState(true);
  const [terms, setTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const ok = name.trim().length >= 2 && terms && !busy;
  const [nudge, setNudge] = useState(0);
  const why = name.trim().length < 2 ? 'Type your name to start' : !terms ? 'Tick the box above to agree first' : null;
  const go = async () => {
    if (!ok) {
      if (name.trim().length >= 2 && !terms) setNudge((n) => n + 1);
      else input.current?.focus();
      return;
    }
    setBusy(true);
    const loc = useLoc ? await locate() : STAN_HQ;
    await start(name, loc, useLoc);
    setBusy(false);
  };
  // once the veil has faded, the form leaves the page (its text no longer sits hidden in the DOM)
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (phase === 'enter') { setGone(false); return; }
    const t = setTimeout(() => setGone(true), 1000);
    return () => clearTimeout(t);
  }, [phase]);
  if (gone) return null;
  return (
    <div className={`veil ${phase === 'enter' ? '' : 'gone'}`}>
      <form className="entry glass glass-strong" onSubmit={(e) => { e.preventDefault(); go(); }} onKeyDown={(e) => { if (e.key === 'Enter' && !(e.target instanceof HTMLInputElement)) { e.preventDefault(); go(); } }}>
        <div className="brandline"><DoorMark size={18} />Doors</div>
        <h1>This is your companion. It opens doors.</h1>
        <p>Type your name. Agents read the public web, then show who you already know who can get you into any event, company or room, and draft the ask.</p>
        <input ref={input} className="field" placeholder="Your full name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} aria-label="Your name" />
        <label className="opt" onClick={(e) => { e.preventDefault(); setUseLoc(!useLoc); }}>
          <span className="grow">Use my location<br /><small>{useLoc ? 'The city builds around where you are' : 'Starts in downtown Toronto'}</small></span>
          <span className={`tog ${useLoc ? 'on' : ''}`} role="switch" aria-checked={useLoc} />
        </label>
        <label className={`opt ${nudge ? 'nudge' : ''}`} key={`terms${nudge}`} onClick={(e) => { e.preventDefault(); setTerms(!terms); }}>
          <span className={`check ${terms ? 'on' : ''}`} role="checkbox" aria-checked={terms} aria-label="I agree to public-web research about me" tabIndex={0} onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); setTerms(!terms); } }}>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M2.5 6.2 5 8.6l4.6-5.2" stroke="#fff" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </span>
          <span className="terms-text"><b>I agree to public-web research about me.</b> Doors reads public pages only, shows the source of every fact, and anyone can remove themselves.</span>
        </label>
        <button className={`btn primary go-btn ${ok ? '' : 'idle'}`} type="submit" aria-disabled={!ok} title={why ?? undefined}>{busy ? 'Finding you…' : 'Build my world'}</button>
        <div className="why" aria-live="polite">{!busy && why && name.trim().length >= 2 ? why : '\u00a0'}</div>
        {error && <div className="err">{error}</div>}
      </form>
    </div>
  );
}

const SITES = [
  { host: 'devpost.com', label: 'Devpost' },
  { host: 'github.com', label: 'GitHub' },
];

export function Candidates() {
  const phase = useRooms((s) => s.phase);
  const cands = useRooms((s) => s.candidates);
  const name = useRooms((s) => s.name);
  const pick = useRooms((s) => s.pick);
  const [picked, setPicked] = useState<string | null>(null);
  const show = phase === 'candidates';
  // hold the last words through the cross-fade out, so nothing flashes empty
  const held = useRef({ name, cands });
  if (show) held.current = { name, cands };
  const nm = show ? name : held.current.name;
  const list = show ? cands : held.current.cands;
  const none = !!list && list.every((c) => c.empty);
  if (none && list) {
    const empty = list[0];
    return (
      <div className={`who ${show ? '' : 'gone'}`}>
        <div>
          <h2>Nothing public turned up for “{nm}”</h2>
          <p>Doors looked on Devpost and GitHub and found no profile with that name. You can still start from your name and paste an event link after.</p>
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 22 }}>
            <button className="btn primary go-btn" style={{ width: 'auto', padding: '0 26px' }} disabled={!!picked} onClick={() => { setPicked(empty.id); pick(empty.id); }}>{picked ? 'Starting…' : 'Start with just my name'}</button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className={`who ${show ? '' : 'gone'}`}>
      <div>
        <h2>Which one is you?</h2>
        <p>{list ? `We found ${list.length - 1} public profile${list.length === 2 ? '' : 's'} for “${nm}”. Pick yours so we only show your world.` : nm ? `Looking for “${nm}” in public profiles…` : 'Looking in public profiles…'}</p>
        <div className="probe">
          {SITES.map((site, i) => {
            const n = list ? list.filter((c) => !c.empty && c.sources.some((u) => hostOf(u).endsWith(site.host))).length : null;
            return (
              <span key={site.host} className={`pb ${n == null ? 'live' : n ? 'hit' : 'miss'}`} style={{ animationDelay: `${i * 90}ms` }}>
                <img src={`/portrait?u=${encodeURIComponent(`https://${site.host}/favicon.ico`)}&s=32`} alt="" />
                {site.label}
                <b>{n == null ? <i className="spin" /> : n ? `${n} found` : 'none'}</b>
              </span>
            );
          })}
        </div>
        <div className="cands">
          {!list &&
            [0, 1, 2].map((i) => (
              <div key={i} className="cand glass skelcard" style={{ animationDelay: `${i * 70}ms` }}>
                <div className="skel" style={{ width: 52, height: 52, borderRadius: '50%' }} />
                <div className="skel" style={{ width: 120, height: 14, marginTop: 14 }} />
                <div className="skel" style={{ width: 160, height: 11, marginTop: 6 }} />
                <div className="skel" style={{ width: 90, height: 11, marginTop: 12 }} />
              </div>
            ))}
          {list?.map((c, i) => (
            <button key={c.id} className={`cand glass resolve ${c.empty ? 'empty' : ''} ${picked === c.id ? 'chosen' : ''}`} style={{ animationDelay: `${i * 70}ms`, opacity: picked && picked !== c.id ? 0.4 : 1 }} disabled={!!picked} onClick={() => { setPicked(c.id); pick(c.id); }}>
              {c.empty ? (
                <>
                  <b style={{ marginTop: 0 }}>None of these</b>
                  <span>Start from just my name. You can paste an event link after.</span>
                </>
              ) : (
                <>
                  <Avatar name={c.name} photoUrl={c.photoUrl} size={52} />
                  <b>{c.name}</b>
                  <span>{plain(c.headline)}</span>
                  <em>{c.sources.map((s) => <span key={s} className="csrc">{hostOf(s)}{new URL(s).pathname}</span>)}</em>
                </>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
