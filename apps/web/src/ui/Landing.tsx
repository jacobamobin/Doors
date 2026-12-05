'use client';
/**
 * The landing page at /: one name box in the middle of a soft live city, then a short story below the fold
 * (agents read the public web, every door has a route, it writes the ask) with the database's real counts.
 * Keyboard first: the box is focused on load, typing anywhere lands in it, arrow/page keys scroll the story,
 * and coming back up to the top puts the cursor back in the box.
 */
import { useEffect, useRef, useState } from 'react';
import { useRooms } from '@/state/store';
import { STAN_HQ } from '@/world/projection';
import { DoorMark } from './Companion';
import { SignUpBlock, savedAccount, type SavedAccount } from './SignUp';

const reduced = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const ORANGE = '212,85,42';

function locate(): Promise<{ lat: number; lng: number }> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(STAN_HQ);
    const done = setTimeout(() => resolve(STAN_HQ), 4000);
    navigator.geolocation.getCurrentPosition(
      (p) => { clearTimeout(done); resolve({ lat: p.coords.latitude, lng: p.coords.longitude }); },
      () => { clearTimeout(done); resolve(STAN_HQ); },
      { timeout: 3500, maximumAge: 600_000 },
    );
  });
}

/** Runs `draw(t, ctx, w, h)` on a canvas at ~30 fps while it is on screen; one still frame under reduced motion. */
function useCanvasLoop(ref: React.RefObject<HTMLCanvasElement | null>, draw: (t: number, ctx: CanvasRenderingContext2D, w: number, h: number) => void) {
  const fn = useRef(draw);
  fn.current = draw;
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    let raf = 0, on = false, last = 0, w = 0, h = 0;
    const t0 = performance.now();
    const still = reduced();
    const size = () => {
      const r = cv.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = r.width; h = r.height;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      cv.getContext('2d')?.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const paint = (now: number) => { const ctx = cv.getContext('2d'); if (ctx && w) { ctx.clearRect(0, 0, w, h); fn.current(still ? 4200 : now - t0, ctx, w, h); } };
    const frame = (now: number) => {
      if (!on) return;
      raf = requestAnimationFrame(frame);
      if (now - last < 32) return;
      last = now;
      paint(now);
    };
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
}

/** A face: a white disc with a grey head-and-shoulders, a hairline rim (orange for you). */
function face(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, a: number, me = false) {
  ctx.save();
  ctx.globalAlpha = a;
  ctx.shadowColor = 'rgba(20,20,30,0.10)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.save();
  ctx.beginPath(); ctx.arc(x, y, r - 1.5, 0, Math.PI * 2); ctx.clip();
  ctx.fillStyle = me ? `rgba(${ORANGE},0.85)` : '#c9c7cf';
  ctx.beginPath(); ctx.arc(x, y - r * 0.18, r * 0.34, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.ellipse(x, y + r * 0.72, r * 0.62, r * 0.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  ctx.lineWidth = me ? 2 : 1;
  ctx.strokeStyle = me ? `rgba(${ORANGE},0.9)` : 'rgba(20,20,30,0.10)';
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}

/** An arc from a to b, drawn up to `p` (0..1) with a darker orange head; fades with `a`. */
function arc(ctx: CanvasRenderingContext2D, a: { x: number; y: number }, b: { x: number; y: number }, p: number, alpha: number, lift = 0.28, away?: { x: number; y: number }) {
  // bowed up, or (with `away`) bowed outward from that point
  const d = Math.hypot(b.x - a.x, b.y - a.y) * lift;
  let mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - d;
  if (away) { const ox = (a.x + b.x) / 2 - away.x, oy = (a.y + b.y) / 2 - away.y, l = Math.hypot(ox, oy) || 1; mx = (a.x + b.x) / 2 + (ox / l) * d; my = (a.y + b.y) / 2 + (oy / l) * d; }
  const q = (t: number) => ({ x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * mx + t * t * b.x, y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * my + t * t * b.y });
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = `rgba(${ORANGE},${0.55 * alpha})`;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  const n = 28;
  for (let i = 0; i <= n * p; i++) { const pt = q(i / n); if (i === 0) ctx.moveTo(pt.x, pt.y); else ctx.lineTo(pt.x, pt.y); }
  ctx.stroke();
  if (p < 1) {
    const h = q(p);
    ctx.fillStyle = `rgba(150,52,18,${0.9 * alpha})`;
    ctx.beginPath(); ctx.arc(h.x, h.y, 2.6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = `rgba(${ORANGE},${0.18 * alpha})`;
    ctx.beginPath(); ctx.arc(h.x, h.y, 7, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

const clamp = (t: number) => Math.max(0, Math.min(1, t));
const ease = (t: number) => 1 - (1 - t) ** 3;

/** The hero's drifting faces and orange arcs, kept to the edges so the name box stays clear. */
function HeroField() {
  const cv = useRef<HTMLCanvasElement>(null);
  // faces on a wide ellipse around the centre (angle, radius scale, size)
  const spots = useRef([
    [-2.7, 1.0, 22], [-2.15, 0.92, 17], [-1.2, 1.02, 19], [-0.45, 0.96, 24], [0.3, 1.0, 18],
    [0.95, 0.94, 21], [1.75, 1.02, 17], [2.45, 0.95, 20], [3.05, 1.0, 16],
  ]);
  useCanvasLoop(cv, (t, ctx, w, h) => {
    const cx = w / 2, cy = h * 0.5;
    const rx = Math.min(w * 0.42, 620), ry = Math.min(h * 0.36, 300);
    // the text and box stay clear: a face that would sit on them moves just above or below
    const box = cv.current?.parentElement?.querySelector('.ld-form')?.getBoundingClientRect();
    const own = cv.current?.getBoundingClientRect();
    const R = box && own ? { l: box.left - own.left - 16, r: box.right - own.left + 16, t: box.top - own.top - 16, b: box.bottom - own.top + 16 } : null;
    const small = w < 700;
    const pos = spots.current.map(([ang, k, r0], i) => {
      const r = small ? r0 * 0.8 : r0;
      let x = cx + Math.cos(ang + Math.sin(t / 9000 + i) * 0.05) * rx * k;
      let y = cy + Math.sin(ang + Math.cos(t / 11000 + i) * 0.05) * ry * k + Math.sin(t / 2600 + i * 1.7) * 5;
      if (small) { x = cx + Math.cos(ang) * (w / 2 - r - 14) + Math.sin(t / 3000 + i) * 4; }
      if (R && x + r > R.l && x - r < R.r && y + r > R.t && y - r < R.b) y = y < (R.t + R.b) / 2 ? Math.max(r + 70, R.t - r) : Math.min(h - r - 60, R.b + r);
      return { x, y, r };
    });
    // you: the face at the lower left, where every arc starts or passes through
    const me = 0;
    // one arc at a time, every 2.4 s, each holding a moment before it fades
    const P = 2400, k = Math.floor(t / P), u = (t % P) / P;
    // around the ring from you, neighbour to neighbour, each bowing outward (never across the name box)
    const pairs = pos.map((_, i) => [(me + i) % pos.length, (me + i + 1) % pos.length]);
    for (let j = 0; j < 3; j++) {
      const idx = k - j;
      if (idx < 0) continue;
      const [a, b] = pairs[idx % pairs.length];
      const age = j + u;
      const p = ease(clamp(age / 0.9));
      const alpha = 1 - clamp((age - 1.4) / 1.4);
      if (alpha > 0) arc(ctx, pos[a], pos[b], p, alpha, 0.22, { x: cx, y: cy });
    }
    pos.forEach((f, i) => face(ctx, f.x, f.y, f.r, 0.95, i === me));
  });
  return <canvas ref={cv} className="ld-field" aria-hidden />;
}

/** Beat 1: source chips feeding a small graph, one agent at a time. */
function BeatSwarm() {
  const cv = useRef<HTMLCanvasElement>(null);
  const SRC = ['Devpost', 'Luma', 'GitHub', 'Meetup'];
  useCanvasLoop(cv, (t, ctx, w, h) => {
    const left = 96, gx = left + (w - left) * 0.58, gy = h / 2;
    const chip = (i: number) => ({ x: left - 6, y: h * (0.17 + i * 0.22) });
    const nodes = Array.from({ length: 9 }, (_, i) => {
      const a = i * 2.39996, r = i === 0 ? 0 : 18 + 11 * Math.sqrt(i);
      return { x: gx + Math.cos(a) * r * 1.25, y: gy + Math.sin(a) * r };
    });
    const CYCLE = 7200, c = t % CYCLE;
    const lit = Math.min(nodes.length, Math.floor(c / 620));
    // edges of the graph so far
    ctx.strokeStyle = 'rgba(20,20,30,0.14)'; ctx.lineWidth = 1;
    for (let i = 1; i < lit; i++) { const p = nodes[i], q = nodes[Math.floor((i - 1) / 2)]; ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(p.x, p.y); ctx.stroke(); }
    // agents in flight: each leaves a chip and lands on the next node
    for (let i = 0; i < nodes.length; i++) {
      const start = i * 620 - 560, p = (c - start) / 560;
      if (p <= 0 || p >= 1) continue;
      const a = chip(i % 4), b = nodes[i];
      const e = ease(p), mx = (a.x + b.x) / 2, my = Math.min(a.y, b.y) - 18;
      const x = (1 - e) ** 2 * a.x + 2 * (1 - e) * e * mx + e * e * b.x, y = (1 - e) ** 2 * a.y + 2 * (1 - e) * e * my + e * e * b.y;
      ctx.strokeStyle = `rgba(${ORANGE},0.22)`; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(mx, my, x, y); ctx.stroke();
      ctx.fillStyle = 'rgb(150,52,18)'; ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill();
    }
    const fade = 1 - clamp((c - CYCLE + 700) / 700);
    nodes.forEach((n, i) => {
      if (i >= lit) return;
      const age = (c - i * 620) / 400;
      const s = 0.6 + 0.4 * ease(clamp(age)) + (age < 1.2 && age > 0 ? 0.25 * Math.sin(age * Math.PI) : 0);
      ctx.globalAlpha = fade;
      ctx.fillStyle = i === 0 ? `rgb(${ORANGE})` : '#fff';
      ctx.strokeStyle = i === 0 ? `rgb(${ORANGE})` : 'rgba(20,20,30,0.22)';
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(n.x, n.y, (i === 0 ? 7 : 5.5) * s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.globalAlpha = 1;
    });
  });
  return (
    <div className="ldb-vis ldb-swarm" aria-hidden>
      <canvas ref={cv} />
      <ul className="ldb-chips">{SRC.map((s, i) => <li key={s} style={{ top: `calc(${17 + i * 22}% - 12px)` }}>{s}</li>)}</ul>
    </div>
  );
}

/** Beat 2: one door card, its three tiers, and the route from you through a friend to it. */
function BeatRoute() {
  return (
    <div className="ldb-vis ldb-route" aria-hidden>
      <svg viewBox="0 0 360 220" preserveAspectRatio="xMinYMid meet" className="ldb-svg">
        <path className="ldr-path" d="M40 168 Q 52 92 112 72 Q 150 62 178 104" fill="none" />
        <circle cx="40" cy="168" r="15" className="ldr-me" />
        <circle cx="112" cy="72" r="13" className="ldr-friend" />
        <text x="40" y="200" textAnchor="middle" className="ldr-lb">You</text>
        <text x="112" y="48" textAnchor="middle" className="ldr-lb">Maya</text>
      </svg>
      <div className="ldr-card">
        <div className="ldr-hd"><DoorMark size={14} /><b>HackAI Toronto</b></div>
        <div className="ldr-tiers"><span>You know</span><span className="on">One hop</span><span>Outside</span></div>
        <div className="ldr-via">via Maya, your teammate on Toolbox</div>
      </div>
      <span className="ldb-ex">Example</span>
    </div>
  );
}

const ASK = 'Hi Maya, we built Toolbox together at Hack the North. Could you introduce me to the HackAI Toronto organisers? Happy to send a short note you can forward.';

/** Beat 3: the drafted intro, typed out, citing the shared project. */
function BeatAsk() {
  const box = useRef<HTMLDivElement>(null);
  const [n, setN] = useState(() => (reduced() ? ASK.length : 0));
  useEffect(() => {
    if (reduced()) return;
    let id: ReturnType<typeof setInterval> | null = null;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting && !id) id = setInterval(() => setN((k) => (k >= ASK.length + 60 ? 0 : k + 2)), 40);
      if (!e.isIntersecting && id) { clearInterval(id); id = null; }
    });
    if (box.current) io.observe(box.current);
    return () => { io.disconnect(); if (id) clearInterval(id); };
  }, []);
  const shown = ASK.slice(0, Math.min(n, ASK.length));
  return (
    <div className="ldb-vis ldb-ask" ref={box} aria-hidden>
      <div className="lda-msg">
        <div className="lda-to">To <b>Maya</b></div>
        <p>{shown}<i className={`lda-caret ${n >= ASK.length ? 'idle' : ''}`} /></p>
        <div className={`lda-cite ${n > 40 ? 'on' : ''}`}><span className="lda-dot" />Cites <b>Toolbox</b> · devpost.com</div>
      </div>
      <span className="ldb-ex">Example</span>
    </div>
  );
}

type Counts = { people: number; projects: number; events: number; sourcePages: number };
function useCounts() {
  const [c, setC] = useState<Counts | null>(null);
  useEffect(() => {
    let stop = false;
    fetch('/api/stats/world').then((r) => (r.ok ? r.json() : null)).then((j) => { if (!stop && j && typeof j.people === 'number' && typeof j.sourcePages === 'number') setC(j); }).catch(() => {});
    return () => { stop = true; };
  }, []);
  return c;
}
const fmt = (v: number) => v.toLocaleString('en-CA');

export function Landing() {
  const phase = useRooms((s) => s.phase);
  const resuming = useRooms((s) => s.resuming);
  const error = useRooms((s) => s.error);
  const start = useRooms((s) => s.start);
  const [name, setName] = useState('');
  const [useLoc, setUseLoc] = useState(true);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const hero = useRef<HTMLElement>(null);
  const story = useRef<HTMLElement>(null);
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
    const loc = useLoc ? await locate() : STAN_HQ;
    await start(name, loc, useLoc);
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

  return (
    <div className={`ld ${show ? '' : 'gone'} ${resuming ? 'resuming' : ''}`} ref={scroller}>
      <header className="ld-top">
        <div className="ld-brand"><DoorMark size={18} />Doors</div>
        <div className="ld-top-r"><SignUpBlock onLanding onWantName={toTop} /></div>
      </header>

      <section className="ld-hero" ref={hero} aria-label="Start">
        <HeroField />
        <div className="ld-wash" aria-hidden />
        <form className="ld-form" onSubmit={(e) => { e.preventDefault(); void go(); }}>
          <h1>The internet knows more about you than you do. Use it.</h1>
          <p className="ld-promise">Doors shows who you already know, and who they know, for any job, team or event. Then it writes the ask.</p>
          <p className="ld-sub">It reads what is public about you: the people you built with, the events you crossed paths at, and who can get you in.</p>
          <div className="ld-box">
            <input ref={input} className="ld-input" placeholder="Type your name" value={name} onChange={(e) => { setName(e.target.value); setHint(false); }}
              onKeyDown={(e) => { if (e.key.length === 1 && (scroller.current?.scrollTop ?? 0) > 40) toTop(); }}
              autoComplete="off" spellCheck={false} aria-label="Your full name" aria-describedby="ld-terms" autoFocus disabled={busy} />
            <button className="ld-go" type="submit" aria-label="Start" disabled={busy}>
              {busy ? <i className="spin" /> : <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden><path d="M4 9h10M10 5l4 4-4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
            </button>
          </div>
          <div className="ld-why" aria-live="polite">{busy ? 'Finding you…' : hint ? 'Type your full name, then press Enter' : error ?? ' '}</div>
          <p className="ld-terms" id="ld-terms">
            Pressing Enter means you agree to public-web research about you. Doors reads public pages only, shows the source of every fact, and anyone can remove themselves.
          </p>
          {back && <button type="button" className="ld-again" onClick={() => reopen(back)}>Welcome back{back.name ? `, ${back.name.split(' ')[0]}` : ''}: open your saved world</button>}
          <button type="button" className="ld-loc" role="switch" aria-checked={useLoc} onClick={() => setUseLoc(!useLoc)}>
            <span className={`tog ${useLoc ? 'on' : ''}`} aria-hidden />
            {useLoc ? 'Use my location: the city builds around you' : 'Location off: starts in downtown Toronto'}
          </button>
        </form>
        <button type="button" className="ld-more" onClick={toStory} tabIndex={-1} aria-hidden>
          How it works
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M3 4.5 6 7.5l3-3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /></svg>
        </button>
      </section>

      <section className="ld-story" ref={story} aria-label="How Doors works">
        <div className="ld-beats">
          <article className="ldb">
            <BeatSwarm />
            <h2>Agents read the public web</h2>
            <p>Agents read Devpost, Luma, GitHub and Meetup to find the people you have already met.</p>
          </article>
          <article className="ldb">
            <BeatRoute />
            <h2>You know someone who knows someone</h2>
            <p>Every job, team or event is a door. You already know someone inside, or a friend of yours does.</p>
          </article>
          <article className="ldb">
            <BeatAsk />
            <h2>It writes the ask</h2>
            <p>Doors drafts the message to your friend, citing what you built together.</p>
          </article>
        </div>
        <p className={`ld-counts tnum ${counts ? 'on' : ''}`} aria-live="polite">
          {counts ? <>So far: <b>{fmt(counts.people)}</b> people, <b>{fmt(counts.projects)}</b> projects and <b>{fmt(counts.events)}</b> events, from <b>{fmt(counts.sourcePages)}</b> public pages read.</> : ' '}
        </p>
        <p className="ld-privacy">Pages are read and enriched by an open model on Canadian GPUs. The chat assistant uses a separate model and sees only short excerpts when you ask it something.</p>
        <p className="ld-close">The people who can get you in are already on the public web. Doors finds the route.</p>
        <button type="button" className="ld-back" onClick={toTop}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden><path d="M3 7.5 6 4.5l3 3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /></svg>
          Type your name
        </button>
      </section>
    </div>
  );
}
