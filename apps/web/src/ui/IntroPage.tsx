'use client';
import { useEffect, useState } from 'react';
import { readIntro, type IntroPayload } from '@/catalog/intro';
import { installSprings } from './springs';
import { Avatar, SourceLink } from './Avatar';
import { WorldCanvas } from './Rooms';

/** The bridge's one-tap page: "Introduce Jacob to Noor?" with the evidence, and Yes / No. */
export function IntroPage({ token }: { token: string }) {
  const [p, setP] = useState<IntroPayload | null | undefined>(undefined);
  const [state, setState] = useState<'ask' | 'yes' | 'no' | 'used'>('ask');
  const key = 'rooms-intro-' + token.slice(-24);
  useEffect(() => {
    installSprings(document.documentElement);
    setP(readIntro(token));
    try { if (localStorage.getItem(key)) setState('used'); } catch { /* private mode */ }
  }, [token, key]);
  const answer = (yes: boolean) => {
    setState(yes ? 'yes' : 'no');
    try { localStorage.setItem(key, yes ? 'yes' : 'no'); } catch { /* private mode */ }
    if (yes && p) {
      try { new BroadcastChannel('rooms').postMessage({ type: 'intro-yes', bridgeId: p.bridge.id, aboutId: p.about?.id ?? null }); } catch { /* old browser */ }
      fetch('/api/intros', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, status: 'yes' }) }).catch(() => {});
    }
  };
  const first = (n: string) => n.split(' ')[0];
  return (
    <>
    <WorldCanvas />
    {p !== undefined && (
    <div className="intro-page">
      <div className="entry glass glass-strong" style={{ width: 460 }}>
        <div className="brand" style={{ marginBottom: 6 }}><i />Rooms</div>
        {!p || state === 'used' ? (
          <p style={{ fontSize: 'var(--t-md)', color: 'var(--ink)' }}>This link has already been answered.</p>
        ) : state === 'ask' ? (
          <>
            <div className="intro-faces">
              <span className="iface"><Avatar name={p.me} photoUrl={null} size={56} kind="me" /><small>{first(p.me)}</small></span>
              <span className="intro-line" />
              <span className="iface you"><Avatar name={p.bridge.name} photoUrl={p.bridge.photoUrl ?? null} size={44} /><small>You</small></span>
              <span className="intro-line" style={{ animationDelay: '0.5s' }} />
              <span className="iface"><Avatar name={p.about?.name ?? p.target} photoUrl={p.about?.photoUrl ?? null} size={56} /><small>{p.about ? first(p.about.name) : p.target}</small></span>
            </div>
            <h1 style={{ fontSize: 'var(--t-xl)', display: 'block', textAlign: 'center' }}>{p.about ? `Introduce ${first(p.me)} to ${first(p.about.name)}?` : `Help ${first(p.me)} with ${p.target}?`}</h1>
            <p style={{ textAlign: 'center' }}>Hi {first(p.bridge.name)}. {p.about ? `${first(p.me)} would like an intro to ${p.about.name}, about ${p.target}.` : `${first(p.me)} would like to talk to you about ${p.target}.`}</p>
            <div className="blurb">{p.blurb}</div>
            {p.evidence.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {p.evidence.map((e, i) => <div key={i} className="evd">{e.text} <SourceLink url={e.url} /></div>)}
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
              <button className="btn go-btn" style={{ flex: 1 }} onClick={() => answer(false)}>Not now</button>
              <button className="btn primary go-btn" style={{ flex: 2 }} onClick={() => answer(true)}>Yes, introduce them</button>
            </div>
            <div className="fine">Rooms never sends messages. Saying yes confirms you know each other.</div>
          </>
        ) : (
          <div className="intro-done">
            <div className={`intro-check ${state}`}>{state === 'yes' ? '✓' : '–'}</div>
            <h1 style={{ fontSize: 'var(--t-xl)', display: 'block', textAlign: 'center' }}>{state === 'yes' ? 'Thanks — link confirmed' : 'No problem'}</h1>
            <p style={{ textAlign: 'center' }}>{state === 'yes' ? `${first(p.me)} will see that you said yes. Forward the blurb when you're ready.` : `${first(p.me)} won't be told anything more.`}</p>
          </div>
        )}
      </div>
    </div>
    )}
    </>
  );
}
