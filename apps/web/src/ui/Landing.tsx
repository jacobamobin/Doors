'use client';
/**
 * The landing page at /: one name box in the middle of a soft live city, then a short story below the fold
 * (agents read the public web, every door has a route, it writes the ask) with the database's real counts.
 * Keyboard first: the box is focused on load, typing anywhere lands in it, arrow/page keys scroll the story,
 * and coming back up to the top puts the cursor back in the box.
 */
import { pauseWorld } from './WorldSync';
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

/** Runs `draw(t, ctx, w, h)` on a canvas every frame while it is on screen; one still frame under reduced motion. */
function useCanvasLoop(ref: React.RefObject<HTMLCanvasElement | null>, draw: (t: number, ctx: CanvasRenderingContext2D, w: number, h: number) => void) {
  const fn = useRef(draw);
  fn.current = draw;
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
}

/** Illustrated people (not real photos: nobody has agreed to anything yet): skin, hair and shirt per face. */
const SKIN = ['#f1c7a5', '#d9a27c', '#b8794f', '#8d5a3a', '#f5d6bd', '#c68b63', '#6e4630', '#e8b48f'];
const HAIR = ['#2b2321', '#5a3a26', '#1d1b1f', '#a8693a', '#3a2a22', '#d8b06a', '#2e2b33', '#7a4a2a'];
const SHIRT = ['#e7e5ea', '#d4552a', '#c9d3df', '#efe2d3', '#d9dfd2', '#f0d4c8', '#dcd6e8', '#cfd8d6'];
function avatar(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, i: number, a = 1, ring: 'me' | 'lit' | null = null) {
  ctx.save();
  ctx.globalAlpha = a;
  ctx.shadowColor = 'rgba(20,20,30,0.14)'; ctx.shadowBlur = r * 0.6; ctx.shadowOffsetY = r * 0.18;
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.save();
  ctx.beginPath(); ctx.arc(x, y, r - Math.max(1.5, r * 0.08), 0, Math.PI * 2); ctx.clip();
  ctx.fillStyle = '#f6f2ec'; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  const hairUp = i % 3 !== 1;
  ctx.fillStyle = SHIRT[i % SHIRT.length];
  ctx.beginPath(); ctx.ellipse(x, y + r * 0.86, r * 0.7, r * 0.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = SKIN[(i * 3) % SKIN.length];
  ctx.fillRect(x - r * 0.13, y + r * 0.08, r * 0.26, r * 0.3);
  if (!hairUp) { ctx.fillStyle = HAIR[(i * 5) % HAIR.length]; ctx.beginPath(); ctx.ellipse(x, y - r * 0.02, r * 0.42, r * 0.5, 0, 0, Math.PI * 2); ctx.fill(); }
  ctx.fillStyle = SKIN[(i * 3) % SKIN.length];
  ctx.beginPath(); ctx.ellipse(x, y - r * 0.12, r * 0.3, r * 0.36, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = HAIR[(i * 5) % HAIR.length];
  ctx.beginPath(); ctx.ellipse(x, y - r * 0.36, r * 0.33, r * 0.18, 0, Math.PI, Math.PI * 2); ctx.fill();
  ctx.restore();
  if (ring) {
    ctx.lineWidth = Math.max(2, r * 0.1);
    ctx.strokeStyle = `rgba(${ORANGE},${ring === 'me' ? 1 : 0.85})`;
    ctx.beginPath(); ctx.arc(x, y, r + ctx.lineWidth / 2, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
}

/** A door beacon: an orange doorway with a glow, the end of every route. */
function beacon(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, glow: number) {
  ctx.save();
  if (glow > 0) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, s * 3.2);
    g.addColorStop(0, `rgba(${ORANGE},${0.32 * glow})`); g.addColorStop(1, `rgba(${ORANGE},0)`);
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, s * 3.2, 0, Math.PI * 2); ctx.fill();
  }
  ctx.shadowColor = 'rgba(20,20,30,0.14)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.roundRect(x - s * 0.62, y - s, s * 1.24, s * 2, s * 0.18); ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = `rgb(${ORANGE})`;
  ctx.beginPath(); ctx.roundRect(x - s * 0.4, y - s * 0.76, s * 0.8, s * 1.6, s * 0.08); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x + s * 0.2, y + s * 0.08, s * 0.08, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

type Pt = { x: number; y: number };
const bez = (a: Pt, m: Pt, b: Pt, t: number) => ({ x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * m.x + t * t * b.x, y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * m.y + t * t * b.y });
/** The control point for an arc from a to b bowed away from `from` (or upward). */
const bow = (a: Pt, b: Pt, k: number, from?: Pt): Pt => {
  const d = Math.hypot(b.x - a.x, b.y - a.y) * k, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  if (!from) return { x: mx, y: my - d };
  const ox = mx - from.x, oy = my - from.y, l = Math.hypot(ox, oy) || 1;
  return { x: mx + (ox / l) * d, y: my + (oy / l) * d };
};
/** An orange arc drawn from a to b up to p (0..1), with a bright head while it travels. */
function arc(ctx: CanvasRenderingContext2D, a: Pt, b: Pt, p: number, alpha: number, k = 0.25, from?: Pt, width = 2) {
  if (p <= 0 || alpha <= 0) return;
  const m = bow(a, b, k, from);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = `rgba(${ORANGE},${0.8 * alpha})`;
  ctx.lineWidth = width;
  ctx.beginPath();
  const n = 40;
  for (let i = 0; i <= n * p; i++) { const q = bez(a, m, b, i / n); if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y); }
  ctx.stroke();
  if (p < 1) {
    const h = bez(a, m, b, p);
    ctx.fillStyle = `rgba(${ORANGE},${0.22 * alpha})`; ctx.beginPath(); ctx.arc(h.x, h.y, 9, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = `rgba(150,52,18,${alpha})`; ctx.beginPath(); ctx.arc(h.x, h.y, 3, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

const clamp = (t: number) => Math.max(0, Math.min(1, t));
const ease = (t: number) => 1 - (1 - t) ** 3;
const easeIO = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Pointer position as -1..1 from the centre, eased; drives parallax. */
const pointer = { x: 0, y: 0, tx: 0, ty: 0 };

/**
 * The hero's people: illustrated faces at three depths around the name box (parallax on the pointer), and on a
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
      const a = side[(k * 2) % side.length], b = side[(k * 2 + 1) % side.length];
      const door = side[(k * 2 + 2) % side.length];
      const dp = { x: door.x + (door.x > cx ? 1 : -1) * (door.r + 34), y: door.y - door.r * 0.2 };
      const fade = 1 - clamp((u - 0.84) / 0.16);
      arc(ctx, origin, a, ease(clamp(u / 0.22)), fade, 0.2, { x: cx, y: cy }, 2.2);
      arc(ctx, a, b, ease(clamp((u - 0.22) / 0.2)), fade, 0.3, { x: cx, y: cy }, 2.2);
      arc(ctx, b, dp, ease(clamp((u - 0.42) / 0.2)), fade, 0.3, { x: cx, y: cy }, 2.2);
      const lit = clamp((u - 0.6) / 0.1);
      beacon(ctx, dp.x, dp.y, small ? 11 : 14, lit * fade);
      (a as { ring?: boolean }).ring = u > 0.2; (b as { ring?: boolean }).ring = u > 0.42;
    }
    [...pos].sort((p, q) => p.z - q.z).forEach((f) => avatar(ctx, f.x, f.y, f.r, f.i, 0.55 + 0.45 * f.z, (f as { ring?: boolean }).ring ? 'lit' : null));
  });
  return <canvas ref={cv} className="ld-field" aria-hidden />;
}

/** The story's three beats as one camera move, driven by how far the story has scrolled (0..1). */
const STORY_FACES = Array.from({ length: 26 }, (_, i) => { const a = i * 2.39996, r = i === 0 ? 0 : 0.07 + 0.047 * Math.sqrt(i); return { x: Math.cos(a) * r * 1.3, y: Math.sin(a) * r, i }; });
const SOURCES = ['Devpost', 'Luma', 'GitHub', 'Meetup'];
function StoryCanvas({ progress }: { progress: React.RefObject<number> }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const shown = useRef(0);
  useCanvasLoop(cv, (t, ctx, w, h) => {
    const still = reduced();
    const target = progress.current ?? 0;
    shown.current += (target - shown.current) * (still ? 1 : 0.12);
    const p = shown.current;
    const small = w < 700;
    // camera: wide on the swarm, then onto the route, then close on the friend as the message writes
    const S = Math.min(w, h * 1.5) * (small ? 1.05 : 0.62);
    const me = STORY_FACES[0], friend = STORY_FACES[13], door = { x: friend.x + 0.1, y: friend.y - 0.2 };
    const c1 = { x: small ? 0 : -0.26, y: small ? -0.04 : 0, z: 1 }, c2 = { x: small ? 0.04 : -0.2, y: -0.05, z: 1.2 }, c3 = { x: friend.x + (small ? -0.02 : -0.04), y: friend.y + (small ? 0.1 : -0.12), z: small ? 1.6 : 1.3 };
    const k1 = easeIO(clamp((p - 0.28) / 0.12)), k2 = easeIO(clamp((p - 0.62) / 0.12));
    const cam = { x: lerp(lerp(c1.x, c2.x, k1), c3.x, k2), y: lerp(lerp(c1.y, c2.y, k1), c3.y, k2), z: lerp(lerp(c1.z, c2.z, k1), c3.z, k2) };
    const X = (v: Pt) => ({ x: w / 2 + (v.x - cam.x) * S * cam.z, y: h / 2 + (v.y - cam.y) * S * cam.z });
    // beat 1: agents leave the sources and land as people, one by one
    const found = Math.round(clamp(p / 0.3) * STORY_FACES.length);
    const srcAlpha = 1 - clamp((p - 0.3) / 0.08);
    const srcs = SOURCES.map((_, i) => X(small ? { x: -0.33 + i * 0.22, y: 0.42 } : { x: -0.47, y: -0.27 + i * 0.18 }));
    if (srcAlpha > 0) {
      ctx.save(); ctx.globalAlpha = srcAlpha;
      ctx.font = `600 ${small ? 11 : 12}px ${getComputedStyle(document.body).fontFamily}`;
      srcs.forEach((s, i) => {
        const label = SOURCES[i], tw = ctx.measureText(label).width + 22;
        ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(20,20,30,0.1)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
        ctx.beginPath(); ctx.roundRect(s.x - tw / 2, s.y - 13, tw, 26, 13); ctx.fill();
        ctx.shadowColor = 'transparent'; ctx.fillStyle = '#3c3c44'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, s.x, s.y + 0.5);
      });
      // agents in flight toward the faces still to be found
      for (let j = 0; j < 10; j++) {
        const q = ((t / 1400 + j / 10) % 1), s = srcs[j % 4], f = X(STORY_FACES[(j * 7 + found) % STORY_FACES.length]);
        const m = { x: (s.x + f.x) / 2, y: Math.min(s.y, f.y) - 30 };
        const hpt = bez(s, m, f, ease(q));
        ctx.fillStyle = `rgba(${ORANGE},${0.85 * (1 - q)})`; ctx.beginPath(); ctx.arc(hpt.x, hpt.y, 3, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
    // the graph: grey ties between the people found
    ctx.save(); ctx.strokeStyle = 'rgba(20,20,30,0.1)'; ctx.lineWidth = 1;
    for (let i = 1; i < found; i++) { const a = X(STORY_FACES[i]), b = X(STORY_FACES[Math.floor((i - 1) / 2)]); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    ctx.restore();
    // beat 2: the route lights up, you → friend → the door
    const r1 = ease(clamp((p - 0.38) / 0.1)), r2 = ease(clamp((p - 0.48) / 0.1));
    const dim = 1 - 0.7 * clamp((p - 0.36) / 0.08);
    const D = X(door);
    arc(ctx, X(me), X(friend), r1, 1, 0.3, undefined, 3);
    arc(ctx, X(friend), D, r2, 1, 0.3, undefined, 3);
    const fr = (small ? 11 : 16) * cam.z;
    for (let i = found - 1; i >= 0; i--) {
      const f = STORY_FACES[i], at = X(f);
      const isMe = i === 0, isFriend = i === 13;
      const pop = ease(clamp(found - i));
      avatar(ctx, at.x, at.y, (isMe || isFriend ? fr * 1.35 : fr) * pop, i + 3, isMe || isFriend ? 1 : dim, isMe ? 'me' : isFriend && r1 >= 1 ? 'lit' : null);
    }
    if (r2 > 0) beacon(ctx, D.x, D.y, 15 * cam.z, r2);
  });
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
      setTyped(Math.round(clamp((p - 0.72) / 0.22) * ASK.length));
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

  const BEATS = [
    { t: 'Agents read the web', c: 'Every page that mentions you.' },
    { t: 'Find the route', c: 'You, a friend, the door.' },
    { t: 'It writes the ask', c: 'Citing what you built.' },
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
          <h1>The internet knows more about you than you do. <em>Use it.</em></h1>
          <p className="ld-promise">Who you know, and who they know, behind any door.</p>
          <div className="ld-box">
            <input ref={input} className="ld-input" placeholder={ph} value={name} onChange={(e) => { setName(e.target.value); setHint(false); }}
              onFocus={() => document.documentElement.classList.add('ld-focus')} onBlur={() => document.documentElement.classList.remove('ld-focus')}
              onKeyDown={(e) => { if (e.key.length === 1 && (scroller.current?.scrollTop ?? 0) > 40) toTop(); }}
              autoComplete="off" spellCheck={false} aria-label="Your full name" aria-describedby="ld-terms" autoFocus disabled={busy} />
            <button type="button" className={`ld-loc ${useLoc ? 'on' : ''}`} role="switch" aria-checked={useLoc} onClick={() => setUseLoc(!useLoc)}
              aria-label={useLoc ? 'Use my location (on)' : 'Use my location (off): starts in downtown Toronto'} title={useLoc ? 'Location on: the city builds around you' : 'Location off: starts in downtown Toronto'}>
              <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden><path d="M9 16s5-4.6 5-8.6A5 5 0 0 0 4 7.4C4 11.4 9 16 9 16z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><circle cx="9" cy="7.4" r="1.8" stroke="currentColor" strokeWidth="1.4" />{!useLoc && <path d="M3 3l12 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}</svg>
            </button>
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
          <StoryCanvas progress={progress} />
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
            <div className="ld-msg-to">To <b>Maya</b><span>Example</span></div>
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
