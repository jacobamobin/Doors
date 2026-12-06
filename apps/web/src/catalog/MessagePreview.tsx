'use client';
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DraftAsk, NodeRef, Person } from '@rooms/core';
import { useRooms } from '@/state/store';
import { nodeName } from '@/state/graph';
import { Avatar } from '@/ui/Avatar';
import { CHANNELS, draftLocal, openUrl, pickChannel, type Channel, type Draft } from './draft';
import { introUrl } from './intro';
import { LINKEDIN } from '@/ui/brandIcons';
import { fetchDraft, isFixture, watchDraft } from '@/state/api';

/** The whole type-in, from the moment a draft is shown (waiting for the server's text included), in ms. */
const TYPE_BUDGET_MS = 2000;
/** On its own a draft types at this rate, and never slower than the budget allows. */
const CPS = 90;
/** Once the text is here, the type-in never takes longer than this: a chat bubble is quick, an email a little longer. */
const REVEAL_CAP_MS: Partial<Record<Channel, number>> = { gmail: 900 };
const REVEAL_CAP_DEFAULT_MS = 600;
/**
 * Types text in by wall time (performance.now, not the shared clock, which caps a frame at 50 ms
 * and so ran slow on a busy page), finishing by `deadline` whatever the channel or length: time spent
 * waiting for the server's draft comes out of the same budget. A timer finishes it even if no frame runs.
 */
function useTyped(text: string, deadline: number, cap: number) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const dur = Math.min(text.length / CPS * 1000, Math.max(0, deadline - start), cap);
    if (!text.length || dur < 60) { setN(text.length); return; }
    setN(0);
    let raf = 0;
    const tick = () => {
      const k = Math.min(text.length, Math.floor(((performance.now() - start) / dur) * text.length));
      setN(k);
      if (k < text.length) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const end = setTimeout(() => { cancelAnimationFrame(raf); setN(text.length); }, dur + 30);
    return () => { cancelAnimationFrame(raf); clearTimeout(end); };
  }, [text, deadline, cap]);
  return { shown: text.slice(0, n), typing: n < text.length };
}

function Screen({ d, to, me, pending, deadline, live }: { d: Draft; to: Person; me?: Person | null; pending?: boolean; deadline: number; live?: boolean }) {
  // streamed text is already arriving at reading speed: show it as it comes, no type-in
  const typed = useTyped(pending ? '' : d.body, live ? 0 : deadline, REVEAL_CAP_MS[d.channel] ?? REVEAL_CAP_DEFAULT_MS);
  // the full text is laid out invisibly underneath, so the bubble has its final size from the first
  // letter and nothing below it moves while it types
  // while the server writes, the local draft holds the space invisibly and a quiet typing indicator
  // sits in it: never an empty coloured bubble, and only one small settle when the real text lands
  const typing = !pending && typed.typing;
  const shown: React.ReactNode = (
    <span className="tw">
      <span className="tw-full" aria-hidden>{d.body}</span>
      {pending ? <span className="tw-live tw-pend"><span className="dots"><i /><i /><i /></span></span> : <span className={`tw-live ${typing ? 'caret' : ''}`}>{typed.shown}</span>}
    </span>
  );
  const handle = to.x ?? to.instagram ?? to.devpost ?? to.name.toLowerCase().replace(/\s+/g, '');
  const bubble = <div className={`bub ${pending ? 'pend' : ''}`}>{shown}</div>;
  if (d.channel === 'gmail')
    return (
      <div className="scr s-gm">
        <div className="top"><span>New message</span><span>— ⤢ ✕</span></div>
        <div className="fld"><label>To</label>{to.email ?? `${to.name}`}</div>
        <div className="fld"><label>Subject</label>{pending ? <span className="skel" style={{ display: 'inline-block', width: 140, height: 10 }} /> : d.subject}</div>
        <div className="body">{shown}</div>
      </div>
    );
  if (d.channel === 'linkedin')
    return (
      <div className="scr s-li">
        <div className="top">
          <svg className="li-mark" width="16" height="16" viewBox="0 0 24 24" aria-hidden><path d={LINKEDIN.path} fill={`#${LINKEDIN.hex}`} /></svg>
          <span>Messaging</span>
        </div>
        <div className="li-to">
          <Avatar name={to.name} photoUrl={to.photoUrl} size={40} />
          <div><b>{to.name}</b>{(to.role ?? to.headline) && <span>{to.role ?? to.headline}</span>}</div>
        </div>
        <div className="li-th">
          {me && <Avatar name={me.name} photoUrl={me.photoUrl} size={30} />}
          <div className="li-msg"><div className="li-who"><b>{me?.name ?? 'You'}</b><span>now</span></div><div className="li-tx">{shown}</div></div>
        </div>
        <div className="li-inp"><span>Write a message…</span><span className="li-send">Send</span></div>
      </div>
    );
  if (d.channel === 'instagram')
    return (
      <div className="scr s-ig">
        <div className="top"><Avatar name={to.name} photoUrl={to.photoUrl} size={30} /><div><b>{handle}</b><span>{to.name}</span></div></div>
        <div className="th">{bubble}</div>
        <div className="inp">Message…</div>
      </div>
    );
  if (d.channel === 'x')
    return (
      <div className="scr s-x">
        <div className="top"><Avatar name={to.name} photoUrl={to.photoUrl} size={30} /><div><b>{to.name}</b><span>@{handle}</span></div></div>
        <div className="th">{bubble}</div>
        <div className="inp">Start a new message</div>
      </div>
    );
  return (
    <div className="scr s-im">
      <div className="top"><Avatar name={to.name} photoUrl={to.photoUrl} size={32} /><b>{to.name}</b></div>
      <div className="th"><span className="ts">iMessage · Today</span>{bubble}</div>
      <div className="inp">iMessage</div>
    </div>
  );
}

export function MessagePreview({ toId, aboutId, target, mode, initial, person, ask }: { toId: string; aboutId: string | null; target: NodeRef; mode: 'in' | 'hired' | 'hi'; initial?: Draft; person?: Person; ask?: DraftAsk | null }) {
  const g = useRooms((s) => s.graph);
  const sessionId = useRooms((s) => s.sessionId);
  // someone at a company who is not on the map yet (an outside row) is passed in by the door
  const inGraph = !!g?.people[toId];
  const to = g?.people[toId] ?? person;
  const [channel, setChannel] = useState<Channel>(() => initial?.channel ?? (to ? pickChannel(to, mode) : 'imessage'));
  const [copied, setCopied] = useState<string | null>(null);
  // drafts written by the server, per channel; `initial` came with the answer
  const [server, setServer] = useState<Partial<Record<Channel, Draft | 'loading' | 'failed'>>>(() => (initial ? { [initial.channel]: initial } : {}));
  // the email as it streams in, per channel, and which channels were streamed (their final text shows without a type-in)
  const [part, setPart] = useState<Partial<Record<Channel, Draft>>>({});
  const tm = useRef<ReturnType<typeof setTimeout> | null>(null);
  const useServer = !isFixture() && !!sessionId;
  const got = server[channel];
  // the type-in budget runs from when this channel's draft is first shown
  const deadline = useMemo(() => performance.now() + TYPE_BUDGET_MS, [channel]);
  useEffect(() => {
    if (!useServer || got) return;
    setServer((m) => ({ ...m, [channel]: 'loading' }));
    let live = true;
    const req = { sessionId: sessionId!, toId, aboutId, target, mode: mode === 'hired' ? 'hired' as const : 'in' as const, channel, ...(ask ? { ask } : {}) };
    const stop = watchDraft(req, (p) => live && p.body && setPart((m) => ({ ...m, [channel]: { ...p, channel } })));
    fetchDraft(req)
      .then((d) => live && setServer((m) => ({ ...m, [channel]: { ...d, channel } })))
      .catch(() => live && setServer((m) => ({ ...m, [channel]: 'failed' })));
    return () => { live = false; stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, useServer]);
  const local = useMemo<Draft | null>(() => (g && inGraph ? draftLocal({ g, to: toId, about: aboutId, targetName: nodeName(g, target), mode, channel }) : g && to ? { channel, subject: null, body: '', blurb: '' } : null), [g, to, inGraph, toId, aboutId, target, mode, channel]);
  const streaming = got === 'loading' ? part[channel] : undefined;
  const pending = got === 'loading' && !streaming;
  const d = got && typeof got === 'object' ? got : streaming ?? local;
  const live = !!part[channel];
  if (!g || !to || !d) return null;
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); } catch { /* clipboard may be blocked */ }
    setCopied(what);
    if (tm.current) clearTimeout(tm.current);
    tm.current = setTimeout(() => setCopied(null), 1600);
  };
  const intro = aboutId && inGraph ? introUrl(g, toId, aboutId, target, d.blurb) : '';
  return (
    <div className="msg">
      <div className="mhd">
        <div className="chs" role="tablist">
          {CHANNELS.map((c) => (
            <button key={c.id} className={c.id === channel ? 'on' : ''} onClick={() => setChannel(c.id)} role="tab" aria-selected={c.id === channel}>{c.label}</button>
          ))}
        </div>
      </div>
      <Screen d={d} to={to} me={g.people[g.meId] ?? null} pending={pending} deadline={deadline} live={live} key={d.channel + (pending ? '…' : live ? 'live' : d.body)} />
      <div className={`acts ${pending || streaming ? 'wait' : ''}`}>
        <button className="btn sm" onClick={() => copy(d.subject ? `${d.subject}\n\n${d.body}` : d.body, 'msg')}>{copied === 'msg' ? 'Copied' : 'Copy'}</button>
        <a className="btn sm" href={openUrl(d, to)} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>Open in {CHANNELS.find((c) => c.id === d.channel)!.label}</a>
        <span className="dtag">{pending || streaming ? 'Writing…' : 'Draft · not sent'}</span>
      </div>
      {d.blurb && (
        <div className={`blurb ${pending ? 'wait' : ''}`}>
          <div className="bh">
            <span>{aboutId ? `For ${to.name.split(' ')[0]} to forward` : `For ${to.name.split(' ')[0]} to pass on`}</span>
            <button className="btn xs" disabled={pending} onClick={() => copy(aboutId ? intro : d.blurb, 'link')}>{copied === 'link' ? 'Copied' : aboutId ? 'Copy intro link' : 'Copy blurb'}</button>
            {aboutId && <a className="btn xs ghost" href={intro} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>Preview</a>}
          </div>
          {pending ? <span className="skel" style={{ display: 'block', height: 34 }} /> : d.blurb}
        </div>
      )}
    </div>
  );
}
