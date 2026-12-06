'use client';
import { SiteLogo } from './SiteLogo';
import { siteOfHost } from './swarm/words';
import './swarm/agents.css';
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { Avatar, hostOf } from './Avatar';
import { plain, cardText } from './format';
import { brandIconSrc } from './brandIcons';

const SITES = [
  { host: 'devpost.com', label: 'Devpost' },
  { host: 'github.com', label: 'GitHub' },
];

/** A candidate's connected profiles as one chip per site, in a steady order: the networks first, then their own site. */
const CHIP_ORDER = ['LinkedIn', 'Instagram', 'X', 'GitHub', 'Devpost', 'TikTok', 'YouTube', 'Luma'];
export function profileChips(urls: readonly string[]): { site: string; host: string }[] {
  // host is what the logo is looked up by: a personal site (github.io, a custom domain) gets the neutral globe, never a network's mark
  const out = new Map<string, { site: string; host: string }>();
  for (const u of urls) {
    let host = '';
    try { host = new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { continue; }
    // a site that is not a known network is their own: it keeps its address ("jacobmobin.com")
    const site = siteOfHost(host) ?? host;
    if (!out.has(site)) out.set(site, { site, host: siteOfHost(host) ? host : 'web' });
  }
  const rank = (s: string) => { const i = CHIP_ORDER.indexOf(s); return i < 0 ? CHIP_ORDER.length : i; };
  return [...out.values()].sort((a, b) => rank(a.site) - rank(b.site));
}

export function Candidates() {
  const phase = useRooms((s) => s.phase);
  const cands = useRooms((s) => s.candidates);
  const name = useRooms((s) => s.name);
  const pick = useRooms((s) => s.pick);
  const still = useRooms((s) => s.stillLooking);
  const error = useRooms((s) => s.error);
  const storePicked = useRooms((s) => s.picked);
  const onboarding = useRooms((s) => s.onboarding);
  const [picked, setPicked] = useState<string | null>(null);
  // a slow lookup: after a few seconds say so, and offer to start from the name alone (the server takes
  // "None of these" at once, list or no list)
  const [slow, setSlow] = useState(false);
  const show = phase === 'candidates' && !onboarding;
  // a pick the server refused sends the visitor back here: the cards are live again
  useEffect(() => { if (show && !storePicked) setPicked(null); }, [show, storePicked]);
  // hold the last words through the cross-fade out, so nothing flashes empty
  const held = useRef({ name, cands });
  if (show) held.current = { name, cands };
  const nm = show ? name : held.current.name;
  const list = show ? cands : held.current.cands;
  const none = !!list && list.every((c) => c.empty) && !still;
  const people = list?.filter((c) => !c.empty).length ?? 0;
  // keyboard: the first profile (or the one button) takes focus as soon as the list arrives
  const box = useRef<HTMLDivElement>(null);
  const arrived = show && !!cands;
  useEffect(() => { if (arrived) setTimeout(() => box.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true }), 60); }, [arrived]);
  useEffect(() => {
    setSlow(false);
    if (!show || cands) return;
    const t = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(t);
  }, [show, cands]);
  if (none && list) {
    const empty = list[0];
    return (
      <div className={`who ${show ? '' : 'gone'}`}>
        <div ref={box}>
          <h2>No public profile found for “{nm}”</h2>
          {error && show && <p className="cand-err" role="alert">{error}</p>}
          <p>Doors looked on Devpost and GitHub and in the people it already holds, and found no one with that name. Start from the name alone and paste an event link after.</p>
          <div style={{ display: 'flex', justifyContent: 'center', marginTop: 22 }}>
            <button className="btn primary go-btn" style={{ width: 'auto', padding: '0 26px' }} disabled={!!picked} onClick={() => { setPicked(empty.id); pick(empty.id); }}>{picked ? 'Starting…' : 'Start from just my name'}</button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className={`who ${show ? '' : 'gone'}`}>
      <div ref={box}>
        <h2>Which one is you?</h2>
        {error && show && <p className="cand-err" role="alert">{error}</p>}
        <p>{list && people ? `We found ${people} public profile${people === 1 ? '' : 's'} for “${nm}”${still ? ' so far' : ''}. Pick yours so we only show your world.` : nm ? `Looking for “${nm}” in public profiles…` : 'Looking in public profiles…'}</p>
        <div className="probe">
          {SITES.map((site, i) => {
            const n = list && !still ? list.filter((c) => !c.empty && c.sources.some((u) => hostOf(u).endsWith(site.host))).length : null;
            return (
              <span key={site.host} className={`pb ${n == null ? 'live' : n ? 'hit' : 'miss'}`} style={{ animationDelay: `${i * 90}ms` }}>
                <img src={brandIconSrc(site.host) ?? `/portrait?u=${encodeURIComponent(`https://${site.host}/favicon.ico`)}&s=32`} alt="" />
                {site.label}
                <b>{n == null ? <i className="spin" /> : n ? `${n} found` : 'none'}</b>
              </span>
            );
          })}
        </div>
        <div className="cands">
          {(!list || (still && !people)) &&
            [0, 1, 2].map((i) => (
              <div key={i} className="cand glass skelcard" style={{ animationDelay: `${i * 70}ms` }}>
                <div className="skel" style={{ width: 52, height: 52, borderRadius: '50%' }} />
                <div className="skel" style={{ width: 120, height: 14, marginTop: 14 }} />
                <div className="skel" style={{ width: 160, height: 11, marginTop: 6 }} />
                <div className="skel" style={{ width: 90, height: 11, marginTop: 12 }} />
              </div>
            ))}
          {list?.filter((c) => !c.empty).map((c, i) => (
            <button key={c.id} className={`cand glass resolve ${picked === c.id ? 'chosen' : ''}`} style={{ animationDelay: `${i * 70}ms`, opacity: picked && picked !== c.id ? 0.4 : 1 }} disabled={!!picked} onClick={() => { setPicked(c.id); pick(c.id); }}>
              <Avatar name={c.name} photoUrl={c.photoUrl} size={52} />
              <b>{c.name}</b>
              <span>{plain(cardText(c.headline))}</span>
              <em className="cand-links" aria-label="Connected profiles">{profileChips(c.sources).map((p) => <span key={p.site} className="cand-link"><SiteLogo site={p.site} host={p.host} size={14} className="cand-ic" />{p.site}</span>)}</em>
            </button>
          ))}
        </div>
        {/* "None of these" sits outside the list, so it is always on screen however many profiles there are */}
        <div className="cand-foot">
          {((!list && slow) || still) && <p className="cand-slow" role="status">{still ? 'Still looking on Devpost and GitHub. More profiles may appear here.' : 'Still looking on Devpost and GitHub. Some names take a minute or two.'}</p>}
          {list?.some((c) => c.empty) ? (
            list.filter((c) => c.empty).map((c) => (
              <button key={c.id} className={`cand-none ${picked === c.id ? 'chosen' : ''}`} disabled={!!picked} onClick={() => { setPicked(c.id); pick(c.id); }}>
                <b>None of these</b><span>Start from just my name. You can paste an event link after.</span>
              </button>
            ))
          ) : slow && (
            <button className={`cand-none ${picked === 'empty' ? 'chosen' : ''}`} disabled={!!picked} onClick={() => { setPicked('empty'); void pick('empty'); }}>
              <b>{picked === 'empty' ? 'Starting from your name…' : 'Start with just my name'}</b>
              <span>Skip the profile lookup. You can paste an event link after.</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
