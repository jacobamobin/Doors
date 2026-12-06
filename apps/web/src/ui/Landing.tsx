'use client';
/**
 * The landing page at /: one name box in the middle of a soft live city, then a short story below the fold
 * (who you know from the public web, the route through a friend, the intro it writes) with the database's real counts.
 * Keyboard first: the box is focused on load, typing anywhere lands in it, arrow/page keys scroll the story,
 * and coming back up to the top puts the cursor back in the box.
 */
import { pauseWorld } from './WorldSync';
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { STAN_HQ } from '@/world/projection';
import { DoorMark } from './Companion';
import { arc, beacon, clamp, drawStory, ease, person, STILL_P } from './landingArt';
import { SignUpBlock, savedAccount, type SavedAccount } from './SignUp';

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Runs `draw(t, ctx, w, h)` on a canvas every frame while it is on screen; one still frame under reduced motion. */
function useCanvasLoop(ref: React.RefObject<HTMLCanvasElement | null>, draw: (t: number, ctx: CanvasRenderingContext2D, w: number, h: number) => void) {
  const fn = useRef(draw);
  fn.current = draw;
  const repaint = useRef(() => {});
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    let raf = 0, on = false, w = 0, h = 0;
    const t0 = performance.now();
    const still = reduced();
    const size = () => {
      const r = cv.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = r.width; h = r.height;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      cv.getContext('2d')?.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const paint = (now: number) => { const ctx = cv.getContext('2d'); if (ctx && w) { ctx.clearRect(0, 0, w, h); fn.current(still ? 5200 : now - t0, ctx, w, h); } };
    repaint.current = () => paint(performance.now());
    const frame = (now: number) => { if (!on) return; raf = requestAnimationFrame(frame); paint(now); };
    size();
    const ro = new ResizeObserver(() => { size(); paint(performance.now()); });
    ro.observe(cv);
    const io = new IntersectionObserver(([e]) => {
      const vis = e.isIntersecting && !document.hidden;
      if (still) { if (vis) paint(performance.now()); return; }
      if (vis && !on) { on = true; raf = requestAnimationFrame(frame); }
      if (!vis && on) { on = false; cancelAnimationFrame(raf); }
    });
    io.observe(cv);
    return () => { on = false; cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); };
  }, [ref]);
  return repaint;
}

/** Pointer position as -1..1 from the centre, eased; drives parallax. */
const pointer = { x: 0, y: 0, tx: 0, ty: 0 };

/**
 * The hero's people: anonymous person glyphs at three depths around the name box (parallax on the pointer), and on a
 * loop an orange route that draws itself from you (the start button) to a face, through a second face, to a
 * door beacon. Fog to white at the edges keeps the type crisp.
 */
function HeroField() {
  const cv = useRef<HTMLCanvasElement>(null);
  // angle, radius scale, size, depth (0 far .. 1 near)
  const spots = useRef([
    [-2.85, 1.0, 20, 0.3], [-2.35, 0.86, 30, 0.8], [-1.9, 1.08, 17, 0.2], [-1.35, 0.98, 24, 0.55], [-0.78, 1.04, 19, 0.35],
    [-0.3, 0.9, 32, 0.9], [0.22, 1.06, 18, 0.25], [0.7, 0.92, 26, 0.65], [1.25, 1.02, 21, 0.4], [1.85, 0.9, 30, 0.85],
    [2.4, 1.05, 18, 0.3], [2.85, 0.94, 25, 0.6],
  ]);
  useCanvasLoop(cv, (t, ctx, w, h) => {
    pointer.x += (pointer.tx - pointer.x) * 0.06; pointer.y += (pointer.ty - pointer.y) * 0.06;
    const cx = w / 2, cy = h * 0.5, small = w < 700;
    const rx = small ? w * 0.46 : Math.min(w * 0.44, 660), ry = small ? h * 0.42 : Math.min(h * 0.4, 330);
    const own = cv.current?.getBoundingClientRect();
    const form = cv.current?.parentElement?.querySelector('.ld-form')?.getBoundingClientRect();
    const go = cv.current?.parentElement?.querySelector('.ld-go')?.getBoundingClientRect();
    const R = form && own ? { l: form.left - own.left - 18, r: form.right - own.left + 18, t: form.top - own.top - 18, b: form.bottom - own.top + 18 } : null;
    const pos = spots.current.map(([ang, k, r0, z], i) => {
      const r = (small ? 0.72 : 1.3) * r0;
      let x = cx + Math.cos(ang + t / 90000) * rx * k + Math.sin(t / 4000 + i) * 4;
      let y = cy + Math.sin(ang + t / 90000) * ry * k + Math.cos(t / 3300 + i * 1.7) * 5;
      x += pointer.x * 26 * z; y += pointer.y * 16 * z;
      if (R && x + r > R.l && x - r < R.r && y + r > R.t && y - r < R.b) y = y < (R.t + R.b) / 2 ? Math.min(y, R.t - r) : Math.max(y, R.b + r);
      return { x, y, r, z, i };
    });
    const origin = go && own ? { x: go.left - own.left + go.width / 2, y: go.top - own.top + go.height / 2 } : { x: cx, y: cy };
    // the route: you → a face → a second face → a door, every 5.2 s, on alternating sides
    const P = 5200, k = Math.floor(t / P), u = (t % P) / P;
    // the route starts at the start button and stays right of or below the type, so it never crosses the headline
    const side = pos.filter((f) => (!R ? f.x > cx : small ? f.y > R.b - 10 : (k % 2 ? f.y > R.b - 10 && f.x > cx - 120 : f.x > R.r - 10) && f.r >= 18)).sort((a, b) => a.y - b.y);
    if (side.length >= 3) {
      const at = (i: number) => side[(((Math.trunc(i) || 0) % side.length) + side.length) % side.length];
      const a = at(k * 2), b = at(k * 2 + 1);
      const door = at(k * 2 + 2);
      const dp = { x: door.x + (door.x > cx ? 1 : -1) * (door.r + 34), y: door.y - door.r * 0.2 };
      const fade = 1 - clamp((u - 0.84) / 0.16);
      arc(ctx, origin, a, ease(clamp(u / 0.22)), fade, 0.2, { x: cx, y: cy }, 2.2);
      arc(ctx, a, b, ease(clamp((u - 0.22) / 0.2)), fade, 0.3, { x: cx, y: cy }, 2.2);
      arc(ctx, b, dp, ease(clamp((u - 0.42) / 0.2)), fade, 0.3, { x: cx, y: cy }, 2.2);
      const lit = clamp((u - 0.6) / 0.1);
      beacon(ctx, dp.x, dp.y, small ? 11 : 14, lit * fade);
      (a as { ring?: boolean }).ring = u > 0.2; (b as { ring?: boolean }).ring = u > 0.42;
    }
    [...pos].sort((p, q) => p.z - q.z).forEach((f) => person(ctx, f.x, f.y, f.r, 0.55 + 0.45 * f.z, (f as { ring?: boolean }).ring ? 'lit' : null));
  });
  return <canvas ref={cv} className="ld-field" aria-hidden />;
}

/**
 * The story's three beats as one picture (drawn in landingArt), driven by how far the story has scrolled (0..1).
 * Under reduced motion each beat is one composed still frame.
 */
function StoryCanvas({ progress, beat, pages }: { progress: React.RefObject<number>; beat: number; pages: number | null }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const shown = useRef(0);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const repaint = useCanvasLoop(cv, (t, ctx, w, h) => {
    const still = reduced();
    const raw = progress.current ?? 0;
    const target = still ? STILL_P[raw < 0.34 ? 0 : raw < 0.66 ? 1 : 2] : raw;
    shown.current += (target - shown.current) * (still ? 1 : 0.12);
    const el = cv.current, msg = el?.parentElement?.querySelector('.ld-msg');
    let card = null;
    if (el && msg) { const a = el.getBoundingClientRect(), b = msg.getBoundingClientRect(); card = { x: b.left - a.left, y: b.top - a.top, w: b.width, h: b.height }; }
    drawStory(ctx, { p: shown.current, t, w, h, pages: pagesRef.current, still, card });
  });
  useEffect(() => { if (reduced()) repaint.current(); }, [beat, pages, repaint]);
  return <canvas ref={cv} className="ld-scanvas" aria-hidden />;
}

const ASK = 'Hi Maya! Intro me to the HackAI organisers? We built Toolbox together.';

type Counts = { people: number; projects: number; events: number; sourcePages: number; edges?: number };
function useCounts() {
  const [c, setC] = useState<Counts | null>(null);
  useEffect(() => {
    let stop = false;
    fetch('/api/stats/world').then((r) => (r.ok ? r.json() : null)).then((j) => { if (!stop && j && typeof j.people === 'number' && typeof j.sourcePages === 'number') setC(j); }).catch(() => {});
    return () => { stop = true; };
  }, []);
  return c;
}
/** The landing's anonymous person glyph as an inline SVG (the canvas draws the same shape). */
function PersonGlyph() {
  return (
    <svg className="ld-pg" width="26" height="26" viewBox="0 0 26 26" aria-hidden>
      <circle cx="13" cy="13" r="12" fill="#efedea" stroke="rgb(212,85,42)" strokeWidth="1.6" />
      <clipPath id="ld-pg-c"><circle cx="13" cy="13" r="11.2" /></clipPath>
      <g clipPath="url(#ld-pg-c)" fill="#b9b4ae"><circle cx="13" cy="11" r="4" /><ellipse cx="13" cy="24" rx="8.3" ry="7" /></g>
    </svg>
  );
}
const fmt = (v: number) => v.toLocaleString('en-CA');

export function Landing() {
  const phase = useRooms((s) => s.phase);
  const resuming = useRooms((s) => s.resuming);
  const error = useRooms((s) => s.error);
  const start = useRooms((s) => s.start);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const hero = useRef<HTMLElement>(null);
  const story = useRef<HTMLElement>(null);
  const progress = useRef(0);
  const [beat, setBeat] = useState(0);
  const [typed, setTyped] = useState(0);
  const counts = useCounts();
  // a world saved with an account on this device: offered, never opened on its own (Enter always starts fresh)
  const [back, setBack] = useState<SavedAccount | null>(null);
  useEffect(() => { setBack(savedAccount()); }, []);
  const reopen = (b: SavedAccount) => { const u = new URL(window.location.href); u.searchParams.set('s', b.sessionId); window.location.assign(u.toString()); };
  const show = phase === 'enter' && !resuming;

  const focusBox = () => input.current?.focus({ preventScroll: true });
  const toTop = () => { scroller.current?.scrollTo({ top: 0, behavior: reduced() ? 'auto' : 'smooth' }); focusBox(); };
  const toStory = () => story.current?.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' });

  useEffect(() => { if (show) focusBox(); }, [show]);

  // the city behind the page drifts and leans with the pointer while the landing is up
  useEffect(() => {
    if (!show) return;
    const root = document.documentElement;
    root.classList.add('landing');
    const move = (e: PointerEvent) => {
      pointer.tx = (e.clientX / innerWidth) * 2 - 1; pointer.ty = (e.clientY / innerHeight) * 2 - 1;
      root.style.setProperty('--ld-mx', pointer.tx.toFixed(3)); root.style.setProperty('--ld-my', pointer.ty.toFixed(3));
    };
    if (!reduced()) window.addEventListener('pointermove', move);
    return () => { window.removeEventListener('pointermove', move); root.classList.remove('landing', 'ld-focus'); };
  }, [show]);

  // the placeholder types itself while the box is empty
  const PH = 'Type your name';
  const [ph, setPh] = useState(PH);
  useEffect(() => {
    if (!show || name || reduced()) { setPh(PH); return; }
    let i = 0;
    const id = setInterval(() => { i = (i + 1) % (PH.length + 28); setPh(PH.slice(0, Math.min(PH.length, i))); }, 90);
    return () => clearInterval(id);
  }, [show, name]);

  // back at the top after reading the story: the cursor goes back in the box
  useEffect(() => {
    const el = hero.current, root = scroller.current;
    if (!el || !root) return;
    let away = false;
    const io = new IntersectionObserver(([e]) => {
      if (e.intersectionRatio < 0.35) away = true;
      else if (e.intersectionRatio > 0.8 && away) { away = false; if (document.activeElement !== input.current) focusBox(); }
    }, { root, threshold: [0, 0.35, 0.8, 1] });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // how far through the story (0..1): drives the camera, the captions and the message
  useEffect(() => {
    const root = scroller.current, st = story.current;
    if (!root || !st) return;
    const on = () => {
      const span = st.offsetHeight - root.clientHeight;
      const p = clamp((root.scrollTop - st.offsetTop) / Math.max(1, span));
      progress.current = p;
      // the story's stage covers the city: stop drawing it there (no entrance), draw again above it
      pauseWorld(root.scrollTop >= st.offsetTop - 2);
      setBeat(p < 0.34 ? 0 : p < 0.66 ? 1 : 2);
      setTyped(reduced() ? (p >= 0.66 ? ASK.length : 0) : Math.round(clamp((p - 0.72) / 0.22) * ASK.length));
    };
    on();
    root.addEventListener('scroll', on, { passive: true });
    return () => { root.removeEventListener('scroll', on); pauseWorld(false); };
  }, []);

  // keyboard: typing anywhere lands in the box; arrows and page keys move through the story
  useEffect(() => {
    if (!show) return;
    const k = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('.su-veil')) return; // the sign-up panel keeps its own keys
      const inBox = t === input.current;
      const inField = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      const root = scroller.current;
      if (!root) return;
      if (inBox && (e.key === 'ArrowDown' || e.key === 'PageDown')) { e.preventDefault(); toStory(); return; }
      if (inField) return;
      if (e.key.length === 1 && e.key !== ' ' && /\S/.test(e.key)) { toTop(); return; } // the key itself goes into the box
      const page = root.clientHeight * 0.85;
      const by = e.key === 'ArrowDown' ? 80 : e.key === 'ArrowUp' ? -80 : e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey) ? page : e.key === 'PageUp' || (e.key === ' ' && e.shiftKey) ? -page : 0;
      if (by && !(t && t.tagName === 'BUTTON' && e.key === ' ')) { e.preventDefault(); root.scrollBy({ top: by, behavior: reduced() ? 'auto' : 'smooth' }); }
      else if (e.key === 'Home') { e.preventDefault(); toTop(); }
      else if (e.key === 'End') { e.preventDefault(); root.scrollTo({ top: root.scrollHeight, behavior: reduced() ? 'auto' : 'smooth' }); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [show]);

  const go = async () => {
    if (busy) return;
    if (name.trim().length < 2) { setHint(true); focusBox(); return; }
    setBusy(true);
    // location is never asked for from the landing: the city starts in downtown Toronto
    await start(name, STAN_HQ, false);
    setBusy(false);
  };

  // once it has faded, the page leaves the DOM
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (show) { setGone(false); return; }
    if (resuming) return;
    const t = setTimeout(() => setGone(true), 700);
    return () => clearTimeout(t);
  }, [show, resuming]);
  if (gone) return null;

  const BEATS = [
    { t: 'Find who you know', c: 'Teammates, events and projects, from public pages.' },
    { t: 'Find the route', c: 'You, a friend, the person you want to meet.' },
    { t: 'Ask for the intro', c: 'A short message, citing what you built together.' },
  ];
  return (
    <div className={`ld ${show ? '' : 'gone'} ${resuming ? 'resuming' : ''} ${busy ? 'entering' : ''}`} ref={scroller}>
      <header className="ld-top">
        <div className="ld-brand"><DoorMark size={18} />Doors</div>
        <div className="ld-top-r"><SignUpBlock onLanding onWantName={toTop} /></div>
      </header>

      <section className="ld-hero" ref={hero} aria-label="Start">
        <HeroField />
        <div className="ld-wash" aria-hidden />
        <form className="ld-form" onSubmit={(e) => { e.preventDefault(); void go(); }}>
          <h1>Reach anyone through people you <em>already know.</em></h1>
          <p className="ld-promise">Doors finds who you know, who they know, and writes the intro.</p>
          <div className="ld-box">
            <input ref={input} className="ld-input" placeholder={ph} value={name} onChange={(e) => { setName(e.target.value); setHint(false); }}
              onFocus={() => document.documentElement.classList.add('ld-focus')} onBlur={() => document.documentElement.classList.remove('ld-focus')}
              onKeyDown={(e) => { if (e.key.length === 1 && (scroller.current?.scrollTop ?? 0) > 40) toTop(); }}
              autoComplete="off" spellCheck={false} aria-label="Your full name" aria-describedby="ld-terms" autoFocus disabled={busy} />
            <button className="ld-go" type="submit" aria-label="Start" disabled={busy}>
              {busy ? <i className="spin" /> : <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden><path d="M4 9h10M10 5l4 4-4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
            </button>
          </div>
          <div className="ld-why" aria-live="polite">{busy ? 'Finding you…' : hint ? 'Your full name, then Enter' : error ?? ' '}</div>
          <p className="ld-terms" id="ld-terms">Enter agrees to public-web research. Every fact cited. Opt out anytime.</p>
          {back && <button type="button" className="ld-again" onClick={() => reopen(back)}>Open your saved world</button>}
        </form>
        <button type="button" className="ld-more" onClick={toStory} tabIndex={-1} aria-label="How it works">
          <svg width="16" height="16" viewBox="0 0 12 12" aria-hidden><path d="M3 4.5 6 7.5l3-3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /></svg>
        </button>
      </section>

      <section className="ld-story" ref={story} aria-label="How Doors works">
        <div className="ld-stick">
          <StoryCanvas progress={progress} beat={beat} pages={counts?.sourcePages ?? null} />
          <div className="ld-beat" aria-live="polite">
            {BEATS.map((b, i) => (
              <div key={b.t} className={`ld-bt ${beat === i ? 'on' : ''}`} aria-hidden={beat !== i}>
                <span className="ld-bn tnum">0{i + 1}</span>
                <h2>{b.t}</h2>
                <p>{b.c}</p>
              </div>
            ))}
          </div>
          <div className={`ld-msg ${beat === 2 ? 'on' : ''}`} aria-hidden>
            <div className="ld-msg-to"><PersonGlyph />To <b>Maya</b><span>Example</span></div>
            <p>{ASK.slice(0, typed)}<i className={`lda-caret ${typed >= ASK.length ? 'idle' : ''}`} /></p>
            <div className={`lda-cite ${typed > 20 ? 'on' : ''}`}><span className="lda-dot" />Toolbox · devpost.com</div>
          </div>
          <ol className="ld-steps" aria-hidden>{BEATS.map((b, i) => <li key={b.t} className={beat >= i ? 'on' : ''} />)}</ol>
        </div>
      </section>

      <section className="ld-end" aria-label="So far">
        <div className={`ld-nums tnum ${counts ? 'on' : ''}`}>
          {/* five numerals at most; links = every evidence-backed link (core's edges), shown only when sent */}
          {counts && ([[counts.people, 'people'], [counts.edges, 'links'], [counts.projects, 'projects'], [counts.events, 'events'], [counts.sourcePages, 'pages']] as const).filter(([v]) => typeof v === 'number').map(([v, l]) => (
            <div key={l}><b>{fmt(v as number)}</b><span>{l}</span></div>
          ))}
        </div>
        <p className="ld-privacy">Pages: an open model on Canadian GPUs. Chat: a separate model, short excerpts only.</p>
        <button type="button" className="ld-back" onClick={toTop}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M3 7.5 6 4.5l3 3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /></svg>
          Type your name
        </button>
      </section>
    </div>
  );
}
