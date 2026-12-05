'use client';
/** StreetPass: the switch next to location, the panel of passes (today's as a strip, earlier ones as rows), and the new-pass toast. */
import { useEffect, useState } from 'react';
import { useRooms } from '@/state/store';
import { isToday, useStreetPass, type Pass } from '@/state/streetpass';
import { Avatar } from './Avatar';
import { openPerson } from './openPerson';

export const SP_COPY = 'StreetPass: remember who you cross paths with at events. Only people who also turned it on. Turn off any time.';

const TZ = 'America/Toronto';
const day = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(iso)).replace(',', '');
const time = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
const mins = (m: number) => (m < 1 ? 'under a minute' : `about ${Math.round(m)} min`);
/** "HackAI Toronto @ StanHQ · Fri Dec 4, 8:05 PM · about 7 min" */
export const passLine = (p: Pass, withDay = true) => `${p.eventName ?? p.placeName ?? 'Nearby'} · ${withDay ? `${day(p.firstAt)}, ` : ''}${time(p.firstAt)} · ${mins(p.minutes)}${p.count > 1 ? `, ${p.count} times` : ''}`;
export const strengthClass = (s: Pass['strength']) => (s === 'hung out' ? 'hung' : s);

export function openPass(p: Pass) {
  openPerson({ personId: p.personId, name: p.name, role: p.role, at: p.eventName ?? p.placeName }, `Draft a follow-up to ${p.name}`);
}

/** One person in a pass: their face with a ring for how long you were near each other. */
export function PassFace({ p, size = 44 }: { p: Pass; size?: number }) {
  return (
    <button className={`sp-face ${strengthClass(p.strength)}`} onClick={() => openPass(p)} title={`${p.name} · ${p.strength}${p.demo ? ' · sample' : ''}`}>
      <Avatar name={p.name} photoUrl={p.photoUrl} size={size} />
      {p.demo && <i className="sp-sample">sample</i>}
    </button>
  );
}

export function PassRow({ p, withDay = true }: { p: Pass; withDay?: boolean }) {
  return (
    <div className="crow sp-row" onClick={() => openPass(p)}>
      <span className={`sp-face ${strengthClass(p.strength)}`}><Avatar name={p.name} photoUrl={p.photoUrl} size={34} /></span>
      <div className="bd">
        <div className="nm">{p.name}{p.demo && <span className="sp-tag">sample</span>}</div>
        <div className="ev" title={passLine(p, withDay)}>{passLine(p, withDay)}</div>
      </div>
      <span className={`sp-str ${strengthClass(p.strength)}`}>{p.strength}</span>
    </div>
  );
}

/** The corner button: opens the panel; the dot shows StreetPass is on. */
export function StreetPassButton() {
  const enabled = useStreetPass((s) => s.enabled);
  const open = useStreetPass((s) => s.open);
  const setOpen = useStreetPass((s) => s.setOpen);
  const phase = useRooms((s) => s.phase);
  const sessionId = useRooms((s) => s.sessionId);
  useEffect(() => { if (sessionId && (phase === 'ready' || phase === 'building')) void useStreetPass.getState().load(); }, [sessionId, phase]);
  return (
    <button className={`mode glass glass-strong home-btn sp-btn ${enabled ? 'on' : ''} ${open ? 'open' : ''}`} onClick={() => setOpen(!open)} aria-pressed={open} aria-label="StreetPass" title={enabled ? 'StreetPass on' : 'StreetPass off'}>
      <svg className="ic" viewBox="0 0 18 18" fill="none"><circle cx="6" cy="9" r="3.2" stroke="currentColor" strokeWidth="1.4" /><circle cx="12" cy="9" r="3.2" stroke="currentColor" strokeWidth="1.4" /></svg>
      {enabled && <i className="sp-dot" />}
    </button>
  );
}

export function StreetPassPanel() {
  const s = useStreetPass();
  const located = useRooms((x) => x.located);
  const view = useRooms((x) => x.view);
  const ask = useRooms((x) => x.ask);
  const [sure, setSure] = useState(false);
  useEffect(() => { if (!s.open) setSure(false); }, [s.open]);
  useEffect(() => {
    if (!s.open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') s.setOpen(false); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [s.open, s]);
  const today = s.passes.filter(isToday);
  const earlier = s.passes.filter((p) => !isToday(p));
  const show = s.open && view === 'map';
  return (
    <section className={`sp-panel glass glass-strong ${show ? 'on' : ''}`} aria-label="StreetPass" aria-hidden={!show}>
      <header className="sp-hd">
        <div className="sp-title">StreetPass</div>
        <button role="switch" aria-checked={s.enabled} className={`sp-switch ${s.enabled ? 'on' : ''}`} disabled={s.busy} onClick={() => void s.setEnabled(!s.enabled)} aria-label={s.enabled ? 'Turn StreetPass off' : 'Turn StreetPass on'}><i /></button>
        <button className="x" aria-label="Close" onClick={() => s.setOpen(false)}>
          <svg width="12" height="12" viewBox="0 0 12 12"><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
      </header>
      <p className="sp-copy">{SP_COPY}</p>
      {s.enabled && !located && <p className="sp-note">Paused: StreetPass records only while location is on.</p>}
      {s.error && <p className="sp-note err">{s.error}</p>}
      {s.passes.some((p) => p.demo) && <p className="sp-note">Passes tagged <span className="sp-tag">sample</span> are demo data, not real records.</p>}

      <div className="sect">Today{today.length ? ` · ${today.length}` : ''}</div>
      {today.length ? (
        <div className="sp-strip">{today.map((p) => <PassFace key={`${p.personId}${p.firstAt}`} p={p} />)}</div>
      ) : <div className="sp-empty">{s.enabled ? 'No passes yet today.' : 'Nobody yet. Turn StreetPass on at an event.'}</div>}
      {today.length > 0 && <div className="sp-list">{today.map((p) => <PassRow key={`r${p.personId}${p.firstAt}`} p={p} withDay={false} />)}</div>}
      {earlier.length > 0 && (
        <>
          <div className="sect">Earlier</div>
          <div className="sp-list">{earlier.map((p) => <PassRow key={`e${p.personId}${p.firstAt}`} p={p} />)}</div>
        </>
      )}
      <div className="sp-legend"><span className="sp-str brief">brief</span> under 3 min <span className="sp-str talked">talked</span> 3 to 20 min <span className="sp-str hung">hung out</span> longer</div>
      <footer className="sp-ft">
        <button className="btn xs" onClick={() => { s.setOpen(false); ask('Who did I meet today?'); }}>Who did I meet today?</button>
        {s.passes.length > 0 && (sure
          ? <button className="btn xs danger" disabled={s.busy} onClick={() => { void s.forget(); setSure(false); }}>Delete {s.passes.length} passes</button>
          : <button className="btn xs ghost" onClick={() => setSure(true)}>Forget my passes</button>)}
      </footer>
    </section>
  );
}

export function StreetPassToast() {
  const t = useStreetPass((s) => s.toast);
  return <div className={`toast sp-toast ${t ? 'on' : ''}`} role="status">{t}</div>;
}
