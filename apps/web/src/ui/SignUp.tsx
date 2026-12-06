'use client';
/**
 * Sign up: a quiet block top right (landing and app). It opens "What you get with an account", shown as
 * App Store-style previews (AccountPreviews). The sheet opens on StreetPass (what it is, the sample passes, the switch);
 * the account form is a second step behind "Create an account". The account is an email linked to this session
 * (POST /api/sessions/:id/account), no password. Once saved the block shows it, offers StreetPass, and the
 * session is remembered on this device so the landing page can offer to reopen it.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRooms } from '@/state/store';
import { useStreetPass } from '@/state/streetpass';
import { isFixture } from '@/state/api';
import { AccountPreviews, NeedsAccount, StreetPassPreview } from './AccountPreviews';
import { Avatar } from './Avatar';
import { SP_COPY, passLine, strengthClass } from './StreetPass';
import { signedIn } from '@/state/streetpass';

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
  const [step, setStep] = useState<'streetpass' | 'account'>('streetpass');
  const [note, setNote] = useState(false);
  const samples = sp.passes.filter((p) => p.demo).slice(0, 3);
  const canSave = !onLanding && !!sessionId && (phase === 'building' || phase === 'ready');

  // sample passes come with the read-only StreetPass load (no write)
  useEffect(() => { if (sessionId && !isFixture()) void useStreetPass.getState().load(); }, [sessionId]);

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

  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return; }
    box.current?.querySelector<HTMLElement>(step === 'account' ? 'input, .su-back' : '.sp-switch')?.focus();
  }, [step]);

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
          {step === 'account' && <button type="button" className="su-back" onClick={() => setStep('streetpass')} aria-label="Back to StreetPass"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M7.5 2.5 4 6l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg></button>}
          <h2 id="su-title">{step === 'streetpass' ? 'StreetPass' : 'Create an account'}</h2>
          <button type="button" className="su-x" onClick={onClose} aria-label="Close"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M3 3l6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg></button>
        </header>
        {step === 'streetpass' ? (
          <>
            <div className="sp-intro">
              <p className="sp-intro-t">{SP_COPY}</p>
              {samples.length > 0 ? (
                <div className="sp-intro-list" aria-label="Sample passes">
                  {samples.map((p) => (
                    <div className="crow sp-row sp-static" key={`${p.personId}${p.firstAt}`}>
                      <span className={`sp-face ${strengthClass(p.strength)}`}><Avatar name={p.name} photoUrl={p.photoUrl} size={34} /></span>
                      <div className="bd">
                        <div className="nm">{p.name}<span className="sp-tag">sample</span></div>
                        <div className="ev" title={passLine(p)}>{passLine(p)}</div>
                      </div>
                      <span className={`sp-str ${strengthClass(p.strength)}`}>{p.strength}</span>
                    </div>
                  ))}
                </div>
              ) : <StreetPassPreview />}
              <div className="sp-intro-sw">
                <div className="sp-intro-swt"><b>StreetPass</b><span>{sp.busy ? 'Saving…' : sp.enabled ? 'On' : 'Off'}</span></div>
                <button type="button" role="switch" aria-checked={sp.enabled} className={`sp-switch ${sp.enabled ? 'on' : ''}`} disabled={sp.busy} onClick={() => (signedIn() ? void sp.setEnabled(!sp.enabled) : setNote(true))} aria-label={sp.enabled ? 'Turn StreetPass off' : 'Turn StreetPass on'}><i /></button>
              </div>
              {sp.error && <p className="su-err" role="alert">{sp.error}</p>}
              <p className="sp-intro-f">Off until you turn it on. Location only while it is on, rounded to about 11 m. Pings are kept 24 hours, and Forget deletes all passes.</p>
            </div>
            <footer className="su-ft">
              {saved ? (
                <div className="su-done">
                  <span className="su-av lg" aria-hidden>{(saved.name || name || '?').charAt(0).toUpperCase()}</span>
                  <div className="su-done-t"><b>Saved</b><span>Your world is linked to your email on this device.</span></div>
                </div>
              ) : (
                <div className="su-first">
                  <p>Want it to keep going after today? Make an account.</p>
                  <button type="button" className="btn primary su-btn" onClick={() => setStep('account')}>Create an account</button>
                </div>
              )}
            </footer>
          </>
        ) : (
          <>
            <AccountPreviews />
            <footer className="su-ft">
              {saved ? (
                <div className="su-done">
                  <span className="su-av lg" aria-hidden>{(saved.name || name || '?').charAt(0).toUpperCase()}</span>
                  <div className="su-done-t"><b>Saved</b><span>Your world is linked to your email on this device.</span></div>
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
          </>
        )}
      </div>
      {note && <NeedsAccount onClose={() => setNote(false)} />}
    </div>,
    document.body,
  );
}
