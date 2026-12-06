'use client';
/**
 * "What you get with an account" as App Store-style previews: a bold caption over a realistic phone showing the
 * Doors mobile app. StreetPass (two phones, a pass forming between them, then the follow-up draft), your world
 * kept (map, doors, a draft) and the calendar (coming soon). Every scene is an example, labelled as such.
 *
 * StreetPass needs an account and the phone app, so the web never runs it for a visitor: its button only opens a
 * small note saying so. On phone widths the previews are a swipeable carousel.
 */
import './account-previews.css';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useRooms } from '@/state/store';
import { portraitSrc } from '@/world/atlas';
import { useImg } from './useImg';
import { DoorMark } from './Companion';

/* ---------- the phone ---------- */

function StatusBar() {
  return (
    <div className="ip-sb" aria-hidden>
      <b>9:41</b>
      <span className="ip-sb-r">
        <svg viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="0.8" /><rect x="5" y="5.5" width="3" height="6.5" rx="0.8" /><rect x="10" y="3" width="3" height="9" rx="0.8" /><rect x="15" y="0" width="3" height="12" rx="0.8" /></svg>
        <svg viewBox="0 0 16 12"><path d="M8 11.2 5.6 8.6a3.4 3.4 0 0 1 4.8 0zM3.4 6.4a6.5 6.5 0 0 1 9.2 0l-1.3 1.3a4.6 4.6 0 0 0-6.6 0zM1.2 4.2a9.6 9.6 0 0 1 13.6 0L13.5 5.5a7.7 7.7 0 0 0-11 0z" /></svg>
        <svg viewBox="0 0 27 12"><rect x="0.5" y="0.5" width="22" height="11" rx="3.2" fill="none" stroke="currentColor" opacity="0.4" /><rect x="2" y="2" width="16" height="8" rx="2" /><path d="M24.5 4v4c.8-.3 1.4-1.1 1.4-2s-.6-1.7-1.4-2z" opacity="0.45" /></svg>
      </span>
    </div>
  );
}

/** A modern iPhone drawn in CSS: titanium bezel, dynamic island, status bar, home indicator. */
export function IPhone({ children, className = '', label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div className={`ip ${className}`} role={label ? 'img' : undefined} aria-label={label}>
      <i className="ip-btn l1" /><i className="ip-btn l2" /><i className="ip-btn l3" /><i className="ip-btn r1" />
      <div className="ip-scr">
        <StatusBar />
        <i className="ip-island" />
        <div className="ip-app">{children}</div>
        <i className="ip-home" />
      </div>
    </div>
  );
}

/* ---------- small pieces of the app ---------- */

const TONES = ['#e9b48f', '#9fb7d9', '#b5d3b0', '#d9a5c0', '#c9b8e6', '#e8cf8e'];
function Face({ name, src, tone = 0, me = false }: { name: string; src?: string | null; tone?: number; me?: boolean }) {
  return (
    <span className={`apf ${me ? 'me' : ''}`} style={{ background: src ? undefined : TONES[tone % TONES.length] }}>
      {src ? <img src={src} alt="" /> : name.charAt(0)}
    </span>
  );
}
function useMyPhoto(): { src: string | null; name: string } {
  const picked = useRooms((s) => s.picked);
  const graph = useRooms((s) => s.graph);
  const name = useRooms((s) => s.name);
  const me = graph ? graph.people[graph.meId] : null;
  const src = useImg(portraitSrc(picked?.photoUrl ?? me?.photoUrl ?? null, 96));
  return { src, name: name || 'You' };
}
const AppHead = ({ right }: { right?: ReactNode }) => (
  <div className="apx-hd"><span className="apx-brand"><DoorMark size={11} />Doors</span>{right}</div>
);
const PassIcon = () => <svg viewBox="0 0 18 18" fill="none" aria-hidden><circle cx="6" cy="9" r="3.2" stroke="currentColor" strokeWidth="1.6" /><circle cx="12" cy="9" r="3.2" stroke="currentColor" strokeWidth="1.6" /></svg>;
/** a light street map for the phone screens */
const MiniMap = ({ className = '' }: { className?: string }) => (
  <svg className={`apx-map ${className}`} viewBox="0 0 200 160" preserveAspectRatio="xMidYMid slice" aria-hidden>
    <rect width="200" height="160" fill="#f3f1ec" />
    <path d="M0 128 C 50 118, 90 140, 140 126 S 200 120, 200 120 V160 H0Z" fill="#dfe6ea" />
    <g stroke="#fff" strokeWidth="5" strokeLinecap="round"><path d="M-5 40 H210" /><path d="M-5 88 H210" /><path d="M40 -5 V130" /><path d="M118 -5 V130" /><path d="M-5 10 L 90 120" /></g>
    <g fill="#e6e2db">{[[8, 52, 24, 26], [52, 50, 54, 30], [130, 50, 26, 30], [164, 50, 30, 30], [52, 6, 54, 26], [130, 6, 60, 26], [8, 96, 24, 20], [130, 96, 40, 18]].map(([x, y, w, h], i) => <rect key={i} x={x} y={y} width={w} height={h} rx="3" />)}</g>
  </svg>
);

/* ---------- 1. StreetPass ---------- */

function PassPhone({ side, me }: { side: 'you' | 'sam'; me: { src: string | null; name: string } }) {
  const you = side === 'you';
  // each phone speaks to its owner: yours names Sam, Sam's names you
  const first = me.name && me.name !== 'You' ? me.name.split(/\s+/)[0] : 'Alex';
  const other = you ? 'Sam' : first;
  return (
    <IPhone className={`aps-ph ${side}`}>
      <AppHead right={<span className="apx-on"><i />StreetPass on</span>} />
      <div className="aps-map">
        <MiniMap />
        <span className="aps-radar"><i /><i /></span>
        <span className="aps-me">{you ? <Face name={me.name} src={me.src} me /> : <Face name="Sam" tone={1} me />}</span>
        <span className="aps-them">{you ? <Face name="Sam" tone={1} /> : <Face name={me.name} src={me.src} />}</span>
      </div>
      <div className="aps-line">Nearby · <b>StreetPass on</b></div>
      <div className="aps-card">
        <span className="aps-card-ic"><PassIcon /></span>
        <span className="aps-card-t"><b>You and {other}</b> were both at <b>HackAI Toronto</b> · 6:40 pm</span>
        <span className="aps-str">talked</span>
      </div>
      {you && (
        <div className="aps-draft">
          <span className="aps-draft-h">Draft to Sam</span>
          <span className="aps-draft-t">Great meeting you at HackAI Toronto. Want to grab a coffee next week?</span>
          <span className="aps-send">Send</span>
        </div>
      )}
    </IPhone>
  );
}

/** "StreetPass needs an account": a small note over the panel, nothing more. It turns nothing on and sends nothing. */
export function NeedsAccount({ onClose }: { onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('.apn-ok')?.focus();
    // Esc closes this note only, not the panel under it
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onClose(); }
      if (e.key === 'Tab') { e.preventDefault(); const f = [...(box.current?.querySelectorAll<HTMLElement>('button') ?? [])]; const i = f.indexOf(document.activeElement as HTMLElement); f[(i + (e.shiftKey ? f.length - 1 : 1)) % f.length]?.focus(); }
    };
    window.addEventListener('keydown', k, true);
    return () => { window.removeEventListener('keydown', k, true); back?.focus?.(); };
  }, [onClose]);
  return createPortal(
    <div className="apn-veil" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="apn" role="alertdialog" aria-modal="true" aria-labelledby="apn-t" aria-describedby="apn-d" ref={box}>
        <button type="button" className="apn-x" onClick={onClose} aria-label="Close"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></button>
        <span className="apn-ic" aria-hidden><PassIcon /></span>
        <h3 id="apn-t">StreetPass needs an account</h3>
        <p id="apn-d">It runs in the Doors phone app, between two people who are signed in and have it turned on. It can’t be turned on from the web.</p>
        <button type="button" className="btn primary apn-ok" onClick={onClose}>Got it</button>
      </div>
    </div>,
    document.body,
  );
}

function StreetPassScene() {
  const me = useMyPhoto();
  const [note, setNote] = useState(false);
  return (
    <div className="aps aps-loop">
      <div className="aps-pair">
        <span className="aps-wave" aria-hidden><i /><i /><i /></span>
        <PassPhone side="sam" me={me} />
        <PassPhone side="you" me={me} />
      </div>
      <div className="aps-ctl">
        <span className="ap-tag">Example</span>
        <button type="button" className="aps-try" onClick={() => setNote(true)} aria-haspopup="dialog">Turn on StreetPass</button>
      </div>
      {note && <NeedsAccount onClose={() => setNote(false)} />}
    </div>
  );
}

/* ---------- 2. Your world, kept ---------- */

function KeepScreen() {
  const me = useMyPhoto();
  const ties: [number, number, string, number][] = [[22, 26, 'Priya', 0], [80, 22, 'Alex', 1], [86, 58, 'Dana', 2], [14, 60, 'Omar', 3], [56, 14, 'Lee', 4]];
  return (
    <>
      <div className="apk-map">
        <MiniMap />
        <svg className="apk-ties" viewBox="0 0 100 80" preserveAspectRatio="none" aria-hidden>
          {ties.map(([x, y], i) => <path key={i} d={`M50 44 Q ${(50 + x) / 2 + 6} ${(44 + y) / 2 - 8} ${x} ${y}`} />)}
        </svg>
        {ties.map(([x, y, n, t], i) => <span key={n} className="apk-face" style={{ left: `${x}%`, top: `${(y / 80) * 100}%`, ['--i' as string]: i }}><Face name={n} tone={t} /></span>)}
        <span className="apk-you" style={{ left: '50%', top: '55%' }}><Face name={me.name} src={me.src} me /><b>You</b></span>
      </div>
      <div className="apk-sheet">
        <i className="apk-grab" />
        <div className="apk-h">5 doors open</div>
        <div className="apk-door">
          <span className="apk-ic" />
          <div className="apk-tx"><b>HackAI Toronto</b><span>On now · 2 you know</span></div>
          <span className="apk-badge dark">You know</span>
        </div>
        <div className="apk-door">
          <span className="apk-ic" />
          <div className="apk-tx"><b>Priya N.</b><span>Built a project with Alex</span></div>
          <span className="apk-badge">One hop</span>
        </div>
        <div className="apk-door">
          <span className="apk-ic" />
          <div className="apk-tx"><b>MakersLounge Meetup</b><span>Dec 15 · 5 you know going</span></div>
          <span className="apk-badge">Dec 15</span>
        </div>
        <div className="apk-draft"><span>Draft</span>Hi Priya, Alex mentioned your project…</div>
        <div className="apk-ask">Ask about a person, a door or a path<i>→</i></div>
      </div>
    </>
  );
}

/* ---------- 3. Calendar ---------- */

function CalScreen() {
  const days = useMemo(() => {
    const t = new Date();
    const mon = new Date(t); mon.setDate(t.getDate() - ((t.getDay() + 6) % 7));
    return Array.from({ length: 7 }, (_, i) => { const d = new Date(mon); d.setDate(mon.getDate() + i); return d; });
  }, []);
  const today = new Date().toDateString();
  const month = new Intl.DateTimeFormat('en-CA', { month: 'long' }).format(new Date());
  return (
    <>
      <div className="apc-hd"><b>{month}</b><span>Your events</span></div>
      <div className="apc-week">
        {days.map((d) => (
          <span key={d.toISOString()} className={d.toDateString() === today ? 'on' : ''}>
            <small>{'MTWTFSS'[(d.getDay() + 6) % 7]}</small><b>{d.getDate()}</b>{d.toDateString() === today && <i />}
          </span>
        ))}
      </div>
      <div className="apc-sect">Today</div>
      <div className="apc-ev">
        <i className="apc-bar" />
        <div className="apc-ev-b">
          <span className="apc-time">6:00 pm · StanHQ</span>
          <b>HackAI Toronto</b>
          <span className="apc-who"><span className="apc-stack"><Face name="Sam" tone={1} /><Face name="Priya" tone={0} /><Face name="Alex" tone={2} /></span>3 people you know going</span>
          <span className="apc-chip">Who to meet</span>
        </div>
      </div>
      <div className="apc-sect">Tue, Dec 15</div>
      <div className="apc-ev">
        <i className="apc-bar b" />
        <div className="apc-ev-b">
          <span className="apc-time">6:00 pm · MakersLounge</span>
          <b>MakersLounge Meetup #14</b>
          <span className="apc-who"><span className="apc-stack"><Face name="Dana" tone={3} /><Face name="Omar" tone={4} /><Face name="Lee" tone={5} /></span>5 people you know going</span>
          <span className="apc-chip">Who to meet</span>
        </div>
      </div>
    </>
  );
}

/* ---------- the row / carousel ---------- */

function Preview({ cap, line, tag, wide = false, children }: { cap: string; line: string; tag?: string; wide?: boolean; children: ReactNode }) {
  return (
    <article className={`ap-item ${wide ? 'wide' : ''}`}>
      <header className="ap-cap"><h3>{cap}</h3><p>{tag && <span className="ap-soon">{tag}</span>}{line}</p></header>
      <div className="ap-stage">{children}</div>
    </article>
  );
}

/** The StreetPass example on its own (no switch of its own): the sheet's first view when there are no sample passes to show. */
export function StreetPassPreview() {
  return (
    <div className="ap sp-only">
      <div className="ap-track"><Preview cap="Remember who you met" line="A pass when you were both there, then the follow-up." wide><StreetPassScene /></Preview></div>
    </div>
  );
}

export function AccountPreviews() {
  const track = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(0);
  const onScroll = () => { const t = track.current; if (t && t.clientWidth) setAt(Math.round(t.scrollLeft / t.clientWidth)); };
  const go = (i: number) => { const t = track.current; if (t) t.scrollTo({ left: i * t.clientWidth, behavior: 'smooth' }); };
  return (
    <div className="ap">
      <div className="ap-track" ref={track} onScroll={onScroll}>
        <Preview cap="Remember who you met" line="StreetPass: a pass when you were both there, then the follow-up." wide>
          <StreetPassScene />
        </Preview>
        <Preview cap="Your world, kept" line="Doors, drafts and people, kept updating.">
          <IPhone label="Example: the Doors map with your ties, two doors and a draft"><KeepScreen /></IPhone>
          <span className="ap-tag below">Example</span>
        </Preview>
        <Preview cap="Your calendar, with the people" line="Who to meet at your next events." tag="Coming soon">
          <IPhone label="Example: a calendar week with two events and the people you know going" className="ap-cal"><CalScreen /></IPhone>
          <span className="ap-tag below">Example</span>
        </Preview>
      </div>
      <div className="ap-dots" role="tablist" aria-label="Previews">
        {[0, 1, 2].map((i) => <button key={i} type="button" role="tab" aria-selected={at === i} aria-label={`Preview ${i + 1} of 3`} className={at === i ? 'on' : ''} onClick={() => go(i)} />)}
      </div>
    </div>
  );
}
