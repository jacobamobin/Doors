'use client';
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { STAN_HQ } from '@/world/projection';
import { Avatar, hostOf } from './Avatar';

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
  const go = async () => {
    if (!ok) return;
    setBusy(true);
    const loc = useLoc ? await locate() : STAN_HQ;
    await start(name, loc);
    setBusy(false);
  };
  return (
    <div className={`veil ${phase === 'enter' ? '' : 'gone'}`}>
      <form className="entry glass glass-strong" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <div className="brandline"><i />Rooms</div>
        <h1>Pick any door. Rooms finds who&rsquo;s holding it.</h1>
        <p>Type your name. Agents read the public web and rebuild every room you&rsquo;ve been in, and who was there.</p>
        <input ref={input} className="field" placeholder="Your full name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} aria-label="Your name" />
        <label className="opt" onClick={(e) => { e.preventDefault(); setUseLoc(!useLoc); }}>
          <span className="grow">Use my location<br /><small>{useLoc ? 'The city builds around where you are' : 'Starts in downtown Toronto'}</small></span>
          <span className={`tog ${useLoc ? 'on' : ''}`} role="switch" aria-checked={useLoc} />
        </label>
        <label className="opt" onClick={(e) => { e.preventDefault(); setTerms(!terms); }}>
          <span className={`check ${terms ? 'on' : ''}`} role="checkbox" aria-checked={terms} aria-label="Accept terms">
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M2.5 6.2 5 8.6l4.6-5.2" stroke="#fff" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </span>
          <span className="terms-text"><b>I agree to public-web research about me.</b> Rooms reads public pages only, shows the source of every fact, and anyone can remove themselves.</span>
        </label>
        <button className="btn primary go-btn" type="submit" disabled={!ok}>{busy ? 'Finding you…' : 'Build my world'}</button>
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
  return (
    <div className={`who ${show ? '' : 'gone'}`}>
      <div>
        <h2>Which one is you?</h2>
        <p>{cands ? `We found ${cands.length - 1 || 'no'} public profile${cands.length === 2 ? '' : 's'} for “${name}”. Pick yours so we only show your rooms.` : `Looking for “${name}” in public profiles…`}</p>
        <div className="probe">
          {SITES.map((site, i) => {
            const n = cands ? cands.filter((c) => !c.empty && c.sources.some((u) => hostOf(u).endsWith(site.host))).length : null;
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
          {!cands &&
            [0, 1, 2].map((i) => (
              <div key={i} className="cand glass skelcard" style={{ animationDelay: `${i * 70}ms` }}>
                <div className="skel" style={{ width: 52, height: 52, borderRadius: '50%' }} />
                <div className="skel" style={{ width: 120, height: 14, marginTop: 14 }} />
                <div className="skel" style={{ width: 160, height: 11, marginTop: 6 }} />
                <div className="skel" style={{ width: 90, height: 11, marginTop: 12 }} />
              </div>
            ))}
          {cands?.map((c, i) => (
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
                  <span>{c.headline}</span>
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
