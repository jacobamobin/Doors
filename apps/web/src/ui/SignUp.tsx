'use client';
/**
 * Sign up: a quiet block top right (landing and app). It opens "What you get with an account": StreetPass,
 * keeping your world, and calendar (coming soon). The account is an email linked to this session
 * (POST /api/sessions/:id/account), no password. Once saved the block shows it, offers StreetPass, and the
 * session is remembered on this device so the landing page can offer to reopen it.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRooms } from '@/state/store';
import { useStreetPass } from '@/state/streetpass';
import { isFixture } from '@/state/api';

const SAVED_KEY = 'doors:account';
export interface SavedAccount { sessionId: string; accountId: string; name: string; at: number }
export function savedAccount(): SavedAccount | null {
  try { const v = JSON.parse(localStorage.getItem(SAVED_KEY) ?? 'null'); return v && typeof v.sessionId === 'string' ? v : null; } catch { return null; }
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** The block top right: "Sign up", or the saved state. */
export function SignUpBlock({ onLanding = false, onWantName }: { onLanding?: boolean; onWantName?: () => void }) {
  const [open, setOpen] = useState(false);
  const sessionId = useRooms((s) => s.sessionId);
  const name = useRooms((s) => s.name);
  const [saved, setSaved] = useState<SavedAccount | null>(null);
  useEffect(() => { const s = savedAccount(); setSaved(s && (onLanding || s.sessionId === sessionId) ? s : null); }, [sessionId, onLanding, open]);
  // the server knows best: an account already linked to this session shows as saved
  useEffect(() => {
    if (onLanding || !sessionId || isFixture()) return;
    let stop = false;
    fetch(`/api/sessions/${sessionId}/account`).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (stop || !j?.account?.id) return;
      const s = { sessionId, accountId: j.account.id as string, name: useRooms.getState().name, at: Date.now() };
      try { localStorage.setItem(SAVED_KEY, JSON.stringify(s)); } catch { /* private mode */ }
      setSaved(s);
    }).catch(() => {});
    return () => { stop = true; };
  }, [sessionId, onLanding]);
  const isSaved = !onLanding && !!saved;
  const initial = (saved?.name || name || '?').trim().charAt(0).toUpperCase();
  return (
    <>
      <button type="button" className={`su-block ${isSaved ? 'saved' : ''} ${onLanding ? 'on-landing' : ''}`} onClick={() => setOpen(true)} aria-haspopup="dialog">
        {isSaved ? <><span className="su-av" aria-hidden>{initial}</span>Saved</> : 'Sign up'}
      </button>
      {open && <SignUpPanel onClose={() => setOpen(false)} onLanding={onLanding} onWantName={onWantName} onSaved={setSaved} saved={isSaved ? saved : null} />}
    </>
  );
}

function SignUpPanel({ onClose, onLanding, onWantName, onSaved, saved }: { onClose: () => void; onLanding: boolean; onWantName?: () => void; onSaved: (s: SavedAccount) => void; saved: SavedAccount | null }) {
  const box = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLElement | null>(null);
  const sessionId = useRooms((s) => s.sessionId);
  const phase = useRooms((s) => s.phase);
  const name = useRooms((s) => s.name);
  const [email, setEmail] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sp = useStreetPass();
  const canSave = !onLanding && !!sessionId && (phase === 'building' || phase === 'ready');

  // focus in, trapped, Esc closes, focus back where it was
  useEffect(() => {
    back.current = document.activeElement as HTMLElement | null;
    const first = box.current?.querySelector<HTMLElement>('input, button:not(.su-x)') ?? box.current?.querySelector<HTMLElement>('button');
    first?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
      if (e.key !== 'Tab' || !box.current) return;
      const f = [...box.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), [tabindex="0"]')];
      if (!f.length) return;
      const a = f[0], z = f[f.length - 1];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    };
    window.addEventListener('keydown', k, true);
    return () => {
      window.removeEventListener('keydown', k, true);
      const to = back.current && back.current !== document.body ? back.current : document.querySelector<HTMLElement>('.su-block');
      to?.focus?.();
    };
  }, [onClose]);

  const submit = async () => {
    if (busy || !sessionId) return;
    const v = email.trim();
    if (!EMAIL.test(v)) { setErr('That does not look like an email address.'); return; }
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`/api/sessions/${sessionId}/account`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: v }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        setErr(r.status === 503 && /not enabled/.test(j.error ?? '') ? 'Accounts are not switched on yet. Try again soon.' : j.error ?? 'Could not save. Try again.');
        return;
      }
      const s = { sessionId, accountId: String(j.accountId), name, at: Date.now() };
      try { localStorage.setItem(SAVED_KEY, JSON.stringify(s)); } catch { /* private mode */ }
      onSaved(s);
      setEmail('');
    } catch {
      setErr('Could not reach Doors. Check your connection and try again.');
    } finally { setBusy(false); }
  };

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="su-veil" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="su-panel" role="dialog" aria-modal="true" aria-labelledby="su-title" ref={box}>
        <header className="su-hd">
          <h2 id="su-title">What you get with an account</h2>
          <button type="button" className="su-x" onClick={onClose} aria-label="Close"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></button>
        </header>
        <div className="su-cards">
          <article className="su-card su-hero">
            <Phones />
            <div className="su-copy">
              <h3>StreetPass</h3>
              <p className="su-one">Who you crossed paths with, then the follow-up.</p>
              <ol className="su-steps" aria-label="How StreetPass works">
                <li className="s1"><i>1</i>You both turn StreetPass on</li>
                <li className="s2"><i>2</i>You are within 40 m for 5 minutes</li>
                <li className="s3"><i>3</i>You both get the pass, then a follow-up</li>
              </ol>
              <ul className="su-facts chips" aria-label="StreetPass privacy">
                <li title="Two members within about 40 m for 5 minutes count as a pass"><b>40 m</b> · 5 min</li>
                <li title="Off until you turn it on, for this session">Off by default</li>
                <li title="Works only while your location is shared">Location on only</li>
                <li title="Positions are rounded to about 11 m">Rounded <b>11 m</b></li>
                <li title="Pings are kept 24 hours">Kept <b>24 h</b></li>
                <li title="“Forget my passes” deletes them all">Forget = delete all</li>
              </ul>
            </div>
          </article>
          <article className="su-card">
            <KeepVisual />
            <h3>Keep your world</h3>
            <p className="su-one">Doors, drafts and people, kept updating.</p>
          </article>
          <article className="su-card muted">
            <CalVisual />
            <h3>Connect your calendar <span className="su-soon">Coming soon</span></h3>
            <p className="su-one">Who to meet at your next events.</p>
          </article>
        </div>
        <footer className="su-ft">
          {saved ? (
            <div className="su-done">
              <span className="su-av lg" aria-hidden>{(saved.name || name || '?').charAt(0).toUpperCase()}</span>
              <div className="su-done-t"><b>Saved</b><span>Your world is linked to your email on this device.</span></div>
              {sp.enabled
                ? <span className="su-on"><i />StreetPass is on</span>
                : <button type="button" className="btn primary su-btn" disabled={sp.busy} onClick={() => void sp.setEnabled(true)}>{sp.busy ? 'Turning on…' : 'Turn on StreetPass'}</button>}
              {sp.error && <p className="su-err" role="alert">{sp.error}</p>}
            </div>
          ) : canSave ? (
            <form className="su-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
              <label htmlFor="su-email" className="su-lb">Save your world{name ? ` as ${name.split(' ')[0]}` : ''}</label>
              <div className="su-row">
                <input id="su-email" className="su-input" type="email" inputMode="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => { setEmail(e.target.value); setErr(null); }} aria-invalid={!!err} aria-describedby="su-consent su-err" disabled={busy} />
                <button type="submit" className="btn primary su-btn" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
              </div>
              <p id="su-consent" className="su-consent">We store your email to save your session. No password yet.</p>
              <p id="su-err" className="su-err" role="alert">{err ?? ''}</p>
            </form>
          ) : (
            <div className="su-first">
              <p>Type your name first. Once your world is built you can save it here.</p>
              <button type="button" className="btn primary su-btn" onClick={() => { onClose(); onWantName?.(); }}>Type your name</button>
            </div>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}

const PhoneFace = () => <svg className="sup-face" viewBox="0 0 32 32" aria-hidden><circle cx="16" cy="16" r="16" /><circle cx="16" cy="12.5" r="5.4" /><path d="M6.5 27.5c.9-5.6 4.8-8.6 9.5-8.6s8.6 3 9.5 8.6" /></svg>;

/** Two phones with StreetPass on drift together; in range, an orange pulse links them and the pass card appears. The steps beside follow the same loop. */
function Phones() {
  return (
    <div className="su-phones" aria-hidden>
      <div className="sup-phone a"><i className="sup-notch" /><PhoneFace /><b>You</b><span className="sup-on">StreetPass on</span></div>
      <div className="sup-phone b"><i className="sup-notch" /><PhoneFace /><b>Sam</b><span className="sup-on">StreetPass on</span></div>
      <span className="sup-ring" /><span className="sup-ring r2" />
      <div className="sup-card"><b>You and Sam</b> were both at <b>HackAI Toronto</b>, 6:40 pm</div>
      <span className="sup-ex">Example</span>
    </div>
  );
}

function KeepVisual() {
  return (
    <ol className="su-keep" aria-hidden>
      {['HackAI Toronto', 'Stan HQ', 'Dana Haidari'].map((t, i) => (
        <li key={t} style={{ ['--i' as string]: i }}><span className="suk-door" />{t}<i>✓</i></li>
      ))}
    </ol>
  );
}

function CalVisual() {
  return (
    <div className="su-cal" aria-hidden>
      {Array.from({ length: 21 }, (_, i) => <span key={i} className={i === 9 || i === 16 ? 'on' : ''} />)}
    </div>
  );
}
