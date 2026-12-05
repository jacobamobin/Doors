'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { NodeRef, Person } from '@rooms/core';
import { useRooms } from '@/state/store';
import { clock } from '@/state/clock';
import { nodeName } from '@/state/graph';
import { Avatar } from '@/ui/Avatar';
import { CHANNELS, draftLocal, openUrl, pickChannel, type Channel, type Draft } from './draft';
import { introUrl } from './intro';

/** Types text in on the shared clock (so it also plays under a deterministic tick). */
function useTyped(text: string, cps = 90) {
  const [n, setN] = useState(0);
  useEffect(() => {
    setN(0);
    const start = clock.now;
    const speed = Math.max(cps, text.length / 1.6);
    const off = clock.onTick(() => {
      const k = Math.min(text.length, Math.floor((clock.now - start) * speed));
      setN(k);
      if (k >= text.length) off();
    });
    return () => { off(); };
  }, [text, cps]);
  return { shown: text.slice(0, n), typing: n < text.length };
}

function Screen({ d, to }: { d: Draft; to: Person }) {
  const { shown, typing } = useTyped(d.body);
  const handle = to.x ?? to.instagram ?? to.devpost ?? to.name.toLowerCase().replace(/\s+/g, '');
  const bubble = <div className={`bub ${typing ? 'typing' : ''}`}>{shown}</div>;
  if (d.channel === 'gmail')
    return (
      <div className="scr s-gm">
        <div className="top"><span>New message</span><span>— ⤢ ✕</span></div>
        <div className="fld"><label>To</label>{to.email ?? `${to.name}`}</div>
        <div className="fld"><label>Subject</label>{d.subject}</div>
        <div className={`body ${typing ? 'typing' : ''}`}>{shown}</div>
        <div className="bot"><span className="send">Send</span><i /><i /></div>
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

export function MessagePreview({ toId, aboutId, target, mode }: { toId: string; aboutId: string | null; target: NodeRef; mode: 'in' | 'hired' | 'hi' }) {
  const g = useRooms((s) => s.graph);
  const to = g?.people[toId];
  const [channel, setChannel] = useState<Channel>(() => (to ? pickChannel(to, mode) : 'imessage'));
  const [copied, setCopied] = useState<string | null>(null);
  const tm = useRef<ReturnType<typeof setTimeout> | null>(null);
  const d = useMemo(() => (g && to ? draftLocal({ g, to: toId, about: aboutId, targetName: nodeName(g, target), mode, channel }) : null), [g, to, toId, aboutId, target, mode, channel]);
  if (!g || !to || !d) return null;
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); } catch { /* clipboard may be blocked */ }
    setCopied(what);
    if (tm.current) clearTimeout(tm.current);
    tm.current = setTimeout(() => setCopied(null), 1600);
  };
  const intro = introUrl(g, toId, aboutId, target, d.blurb);
  return (
    <div className="msg">
      <div className="mhd">
        <div className="chs" role="tablist">
          {CHANNELS.map((c) => (
            <button key={c.id} className={c.id === channel ? 'on' : ''} onClick={() => setChannel(c.id)} role="tab" aria-selected={c.id === channel}>{c.label}</button>
          ))}
        </div>
        <span className="dtag">Draft — not sent</span>
      </div>
      <Screen d={d} to={to} key={d.channel + d.body} />
      <div className="acts">
        <button className="btn sm" onClick={() => copy(d.subject ? `${d.subject}\n\n${d.body}` : d.body, 'msg')}>{copied === 'msg' ? 'Copied' : 'Copy'}</button>
        <a className="btn sm" href={openUrl(d, to)} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>Open in {CHANNELS.find((c) => c.id === d.channel)!.label}</a>
      </div>
      {aboutId && (
        <div className="blurb">
          <div className="bh">A blurb {to.name.split(' ')[0]} can forward</div>
          {d.blurb}
          <div className="acts" style={{ marginTop: 8 }}>
            <button className="btn sm" onClick={() => copy(intro, 'link')}>{copied === 'link' ? 'Link copied' : 'Copy one-tap intro link'}</button>
            <a className="btn sm" href={intro} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>Preview</a>
          </div>
        </div>
      )}
    </div>
  );
}
