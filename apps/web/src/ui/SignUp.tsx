'use client';
/**
 * Sign up: a quiet block top right (landing and app). It opens "What you get with an account", shown as
 * App Store-style previews (AccountPreviews): StreetPass, keeping your world, and calendar (coming soon). The account is an email linked to this session
 * (POST /api/sessions/:id/account), no password. Once saved the block shows it, offers StreetPass, and the
 * session is remembered on this device so the landing page can offer to reopen it.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRooms } from '@/state/store';
import { useStreetPass } from '@/state/streetpass';
import { isFixture } from '@/state/api';
import { AccountPreviews } from './AccountPreviews';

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
      if (document.querySelector('.apn')) return; // the StreetPass note on top handles its own keys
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
      <div className="su-panel ap-panel" role="dialog" aria-modal="true" aria-labelledby="su-title" ref={box}>
        <header className="su-hd">
          <h2 id="su-title">What you get with an account</h2>
          <button type="button" className="su-x" onClick={onClose} aria-label="Close"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></button>
        </header>
        <AccountPreviews />
        <section className="ap-facts" aria-label="StreetPass privacy">
          <h4><svg viewBox="0 0 18 18" fill="none" aria-hidden><circle cx="6" cy="9" r="3.2" stroke="currentColor" strokeWidth="1.6" /><circle cx="12" cy="9" r="3.2" stroke="currentColor" strokeWidth="1.6" /></svg>StreetPass</h4>
          <ul>
            <li title="Two members within about 40 m for 5 minutes count as a pass"><b>40 m</b> · 5 min</li>
            <li title="Off until you turn it on, for this session">Off by default</li>
            <li title="Works only while your location is shared">Location only while on</li>
            <li title="Positions are rounded to about 11 m">Rounded to <b>11 m</b></li>
            <li title="Pings are kept 24 hours">Kept <b>24 h</b></li>
            <li title="“Forget my passes” deletes them all">Forget = delete all</li>
          </ul>
        </section>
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
