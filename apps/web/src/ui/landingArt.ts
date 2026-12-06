/**
 * Canvas drawing for the landing page only: one anonymous person glyph, the source marks, the door beacon, and the
 * story stage (three beats as one scroll-driven scene). No photos and no illustrated faces: nobody has agreed to
 * anything yet when this is on screen.
 */

export const ORANGE = '212,85,42';
const INK = '#1f1f26';

export type Pt = { x: number; y: number };
export const clamp = (t: number) => Math.max(0, Math.min(1, t));
export const ease = (t: number) => 1 - (1 - t) ** 3;
export const easeIO = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const TAU = Math.PI * 2;
const rad = (deg: number) => (deg * Math.PI) / 180;
/** A stable 0..1 hash for an index (so particles keep their own speed and bend). */
const hash = (i: number) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

let fontCache = '';
export const fontFamily = () => (fontCache ||= (typeof document !== 'undefined' ? getComputedStyle(document.body).fontFamily : '') || 'system-ui, sans-serif');

/**
 * The one person glyph used everywhere on the landing: a head-and-shoulders silhouette in a white disc, neutral
 * grey; an orange ring when highlighted ('me' is solid, 'lit' slightly softer).
 */
export function person(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, a = 1, ring: 'me' | 'lit' | null = null) {
  if (r <= 0.5 || a <= 0) return;
  ctx.save();
  ctx.globalAlpha = a;
  ctx.shadowColor = 'rgba(20,20,30,0.13)'; ctx.shadowBlur = r * 0.55; ctx.shadowOffsetY = r * 0.16;
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  ctx.shadowColor = 'transparent';
  const inner = r - Math.max(1.5, r * 0.09);
  ctx.save();
  ctx.beginPath(); ctx.arc(x, y, inner, 0, TAU); ctx.clip();
  ctx.fillStyle = '#efedea'; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  ctx.fillStyle = ring ? '#b9b4ae' : '#c4c0bb';
  // shoulders
  ctx.beginPath(); ctx.ellipse(x, y + inner * 0.98, inner * 0.74, inner * 0.62, 0, 0, TAU); ctx.fill();
  // head
  ctx.beginPath(); ctx.arc(x, y - inner * 0.16, inner * 0.36, 0, TAU); ctx.fill();
  ctx.restore();
  if (ring) {
    ctx.lineWidth = Math.max(2, r * 0.11);
    ctx.strokeStyle = `rgba(${ORANGE},${ring === 'me' ? 1 : 0.85})`;
    ctx.beginPath(); ctx.arc(x, y, r + ctx.lineWidth / 2, 0, TAU); ctx.stroke();
  }
  ctx.restore();
}

/** A door beacon: an orange doorway with a glow, the end of every route. */
export function beacon(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, glow: number) {
  if (glow <= 0) return;
  ctx.save();
  ctx.globalAlpha = Math.min(1, glow * 1.4);
  const g = ctx.createRadialGradient(x, y, 0, x, y, s * 3.2);
  g.addColorStop(0, `rgba(${ORANGE},${0.3 * glow})`); g.addColorStop(1, `rgba(${ORANGE},0)`);
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, s * 3.2, 0, TAU); ctx.fill();
  ctx.shadowColor = 'rgba(20,20,30,0.14)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.roundRect(x - s * 0.62, y - s, s * 1.24, s * 2, s * 0.18); ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = `rgb(${ORANGE})`;
  ctx.beginPath(); ctx.roundRect(x - s * 0.4, y - s * 0.76, s * 0.8, s * 1.6, s * 0.08); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x + s * 0.2, y + s * 0.08, s * 0.08, 0, TAU); ctx.fill();
  ctx.restore();
}

export const bez = (a: Pt, m: Pt, b: Pt, t: number) => ({ x: (1 - t) ** 2 * a.x + 2 * (1 - t) * t * m.x + t * t * b.x, y: (1 - t) ** 2 * a.y + 2 * (1 - t) * t * m.y + t * t * b.y });
/** The control point for an arc from a to b bowed away from `from` (or upward). */
export const bow = (a: Pt, b: Pt, k: number, from?: Pt): Pt => {
  const d = Math.hypot(b.x - a.x, b.y - a.y) * k, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  if (!from) return { x: mx, y: my - d };
  const ox = mx - from.x, oy = my - from.y, l = Math.hypot(ox, oy) || 1;
  return { x: mx + (ox / l) * d, y: my + (oy / l) * d };
};
/** An orange arc drawn from a to b up to p (0..1), with a bright head while it travels. */
export function arc(ctx: CanvasRenderingContext2D, a: Pt, b: Pt, p: number, alpha: number, k = 0.25, from?: Pt, width = 2) {
  if (p <= 0 || alpha <= 0) return;
  const m = bow(a, b, k, from);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = `rgba(${ORANGE},${0.9 * alpha})`;
  ctx.lineWidth = width;
  ctx.beginPath();
  const n = 48;
  for (let i = 0; i <= n * p; i++) { const q = bez(a, m, b, i / n); if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y); }
  ctx.stroke();
  if (p < 1) {
    const h = bez(a, m, b, p);
    ctx.fillStyle = `rgba(${ORANGE},${0.22 * alpha})`; ctx.beginPath(); ctx.arc(h.x, h.y, width * 4, 0, TAU); ctx.fill();
    ctx.fillStyle = `rgba(150,52,18,${alpha})`; ctx.beginPath(); ctx.arc(h.x, h.y, width * 1.4, 0, TAU); ctx.fill();
  }
  ctx.restore();
}

// ---------- source marks (simple monochrome marks drawn here; nothing hotlinked) ----------

const GH = new Map<number, Path2D>();
const GH_D = 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12';
const X_D = 'M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z';
const svgPath = (d: string) => { const k = d.length; if (!GH.has(k)) GH.set(k, new Path2D(d)); return GH.get(k)!; };

export type Source = { id: string; label: string };
export const SOURCES: Source[] = [
  { id: 'devpost', label: 'Devpost' }, { id: 'github', label: 'GitHub' }, { id: 'linkedin', label: 'LinkedIn' }, { id: 'luma', label: 'Luma' },
  { id: 'instagram', label: 'Instagram' }, { id: 'meetup', label: 'Meetup' }, { id: 'x', label: 'X' }, { id: 'site', label: 'Sites' },
];

/** A source's mark, centred at (x, y), about s wide, in one ink colour. */
export function mark(ctx: CanvasRenderingContext2D, id: string, x: number, y: number, s: number, color = INK) {
  ctx.save();
  ctx.fillStyle = color; ctx.strokeStyle = color;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const F = fontFamily();
  switch (id) {
    case 'github':
    case 'x': {
      const k = s / 24;
      ctx.translate(x - s / 2, y - s / 2); ctx.scale(k, k);
      ctx.fill(svgPath(id === 'github' ? GH_D : X_D));
      break;
    }
    case 'devpost': {
      // a pointy-sided hexagon with a D inside
      ctx.lineWidth = s * 0.09; ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i < 6; i++) { const a = rad(60 * i); const px = x + Math.cos(a) * s * 0.52, py = y + Math.sin(a) * s * 0.46; if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); }
      ctx.closePath(); ctx.stroke();
      ctx.font = `800 ${s * 0.5}px ${F}`; ctx.fillText('D', x + s * 0.01, y + s * 0.03);
      break;
    }
    case 'linkedin': {
      ctx.beginPath(); ctx.roundRect(x - s / 2, y - s / 2, s, s, s * 0.16); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = `800 ${s * 0.6}px ${F}`; ctx.fillText('in', x + s * 0.04, y + s * 0.04);
      break;
    }
    case 'instagram': {
      ctx.lineWidth = s * 0.1;
      ctx.beginPath(); ctx.roundRect(x - s * 0.45, y - s * 0.45, s * 0.9, s * 0.9, s * 0.26); ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, s * 0.2, 0, TAU); ctx.stroke();
      ctx.beginPath(); ctx.arc(x + s * 0.24, y - s * 0.24, s * 0.06, 0, TAU); ctx.fill();
      break;
    }
    case 'luma': {
      ctx.font = `800 ${s * 0.46}px ${F}`; ctx.fillText('luma', x, y + s * 0.02);
      break;
    }
    case 'meetup': {
      ctx.font = `italic 800 ${s * 0.38}px ${F}`; ctx.fillText('meetup', x, y + s * 0.02);
      break;
    }
    default: {
      // a personal site: a globe
      ctx.lineWidth = s * 0.075;
      ctx.beginPath(); ctx.arc(x, y, s * 0.44, 0, TAU); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(x, y, s * 0.18, s * 0.44, 0, 0, TAU); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x - s * 0.44, y); ctx.lineTo(x + s * 0.44, y); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x - s * 0.38, y - s * 0.22); ctx.lineTo(x + s * 0.38, y - s * 0.22); ctx.moveTo(x - s * 0.38, y + s * 0.22); ctx.lineTo(x + s * 0.38, y + s * 0.22); ctx.stroke();
    }
  }
  ctx.restore();
}

function shadowed(ctx: CanvasRenderingContext2D, blur: number, dy: number, a = 0.12) {
  ctx.shadowColor = `rgba(20,20,30,${a})`; ctx.shadowBlur = blur; ctx.shadowOffsetY = dy;
}

/** A source tile: a white rounded square with the mark and its name under it; `lit` 0..1 rings it orange. */
function tile(ctx: CanvasRenderingContext2D, src: Source, x: number, y: number, T: number, lit: number, a: number, labels: boolean) {
  if (a <= 0 || T <= 1) return;
  ctx.save();
  ctx.globalAlpha = a;
  shadowed(ctx, T * 0.35, T * 0.1, 0.12);
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.roundRect(x - T / 2, y - T / 2, T, T, T * 0.24); ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(20,20,30,0.07)'; ctx.stroke();
  if (lit > 0) { ctx.lineWidth = 2; ctx.strokeStyle = `rgba(${ORANGE},${0.75 * lit})`; ctx.beginPath(); ctx.roundRect(x - T / 2 - 3, y - T / 2 - 3, T + 6, T + 6, T * 0.28); ctx.stroke(); }
  mark(ctx, src.id, x, y, T * 0.46);
  if (labels) {
    const fs = Math.max(10, T * 0.16);
    ctx.globalAlpha = 1;
    pill(ctx, src.label, x, y + T / 2 + 6 + fs, fs, a, 'soft');
  }
  ctx.restore();
}

/**
 * A page card: back = a plain page (grey lines); front = the same page with the one line about you highlighted.
 * `flip` 0..1 turns it over (0 back, 1 front). Drawn centred at (x, y), w wide.
 */
function card(ctx: CanvasRenderingContext2D, src: Source, x: number, y: number, w: number, flip: number, a: number, seed: number) {
  if (a <= 0 || w <= 2) return;
  const h = w * 0.68, sx = Math.max(0.04, Math.abs(Math.cos(flip * Math.PI))), front = flip > 0.5;
  ctx.save();
  ctx.globalAlpha = a;
  ctx.translate(x, y); ctx.scale(sx, 1);
  shadowed(ctx, w * 0.18, w * 0.06, 0.13);
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.roundRect(-w / 2, -h / 2, w, h, w * 0.08); ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 1; ctx.strokeStyle = front ? `rgba(${ORANGE},0.35)` : 'rgba(20,20,30,0.08)'; ctx.stroke();
  const pad = w * 0.1, lh = h * 0.1, top = -h / 2 + pad;
  // header: the source's mark and a title bar
  mark(ctx, src.id, -w / 2 + pad + lh * 0.9, top + lh * 0.7, lh * 1.7, '#3a3a44');
  ctx.fillStyle = 'rgba(20,20,30,0.18)'; ctx.beginPath(); ctx.roundRect(-w / 2 + pad + lh * 2.4, top + lh * 0.2, w * 0.42, lh, lh / 2); ctx.fill();
  const hl = Math.floor(hash(seed) * 3);
  for (let i = 0; i < 3; i++) {
    const ly = top + lh * 2.6 + i * lh * 1.8, lw = (w - pad * 2) * (i === 2 ? 0.6 : 0.92 - hash(seed + i) * 0.15);
    if (front && i === hl) {
      ctx.fillStyle = `rgba(${ORANGE},0.16)`; ctx.beginPath(); ctx.roundRect(-w / 2 + pad - lh * 0.4, ly - lh * 0.45, lw + lh * 0.8, lh * 1.9, lh * 0.5); ctx.fill();
      ctx.fillStyle = `rgb(${ORANGE})`;
    } else ctx.fillStyle = 'rgba(20,20,30,0.11)';
    ctx.beginPath(); ctx.roundRect(-w / 2 + pad, ly, lw, lh, lh / 2); ctx.fill();
  }
  ctx.restore();
}

function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, a: number, tone: 'ink' | 'orange' | 'soft' = 'ink') {
  if (a <= 0) return;
  ctx.save();
  ctx.globalAlpha = a;
  ctx.font = `650 ${size}px ${fontFamily()}`;
  const tw = ctx.measureText(text).width + size * 1.4, th = size * 2;
  if (tone !== 'soft') shadowed(ctx, 8, 2, 0.1);
  ctx.fillStyle = tone === 'orange' ? `rgb(${ORANGE})` : tone === 'soft' ? 'rgba(252,251,249,0.92)' : '#fff';
  ctx.beginPath(); ctx.roundRect(x - tw / 2, y - th / 2, tw, th, th / 2); ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = tone === 'orange' ? '#fff' : tone === 'soft' ? '#8a8a94' : '#2a2a33';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + size * 0.05);
  ctx.restore();
}

// ---------- the story stage ----------

type Node = { n: Pt; tier: 0 | 1 | 2 | 3; parent: number; i: number };
const polar = (deg: number, kx: number, ky = kx): Pt => ({ x: Math.cos(rad(deg)) * kx, y: Math.sin(rad(deg)) * ky });
const TILE_AT = SOURCES.map((_, i) => polar(-67.5 + i * 45, 0.9, 0.86));
/** The known ring: each one is also the landing slot of a page card, so the cards turn into the people you know. */
const KNOWN_DEG = [-50, 0, 50, 130, 180, 230];
const FRIEND = 0; // the known person at -50° (upper right) is the friend the route runs through
const DOOR_DEG = -24;
const NODES: Node[] = (() => {
  const out: Node[] = [{ n: { x: 0, y: 0 }, tier: 0, parent: -1, i: 0 }];
  KNOWN_DEG.forEach((d) => out.push({ n: polar(d, 0.5), tier: 1, parent: 0, i: out.length }));
  const near = (deg: number, tier: 1 | 2) => {
    let best = 0, bd = 1e9;
    out.forEach((o, j) => { if (o.tier !== tier) return; const a = (Math.atan2(o.n.y, o.n.x) * 180) / Math.PI; const dd = Math.abs((((deg - a) % 360) + 540) % 360 - 180); if (dd < bd) { bd = dd; best = j; } });
    return best;
  };
  for (let i = 0; i < 10; i++) { const d = -72 + i * 36 + (i % 2 ? 6 : -6); out.push({ n: polar(d, 0.75, 0.74), tier: 2, parent: near(d, 1), i: out.length }); }
  for (let i = 0; i < 16; i++) {
    const d = -90 + i * 22.5 + 8;
    if (Math.abs((((d - DOOR_DEG) % 360) + 540) % 360 - 180) < 14) continue;
    out.push({ n: polar(d, 0.98, 0.95), tier: 3, parent: near(d, 2), i: out.length });
  }
  return out;
})();
const DOOR: Pt = polar(DOOR_DEG, 0.98, 0.95);

export type StoryInput = { p: number; t: number; w: number; h: number; pages: number | null; still: boolean; card?: { x: number; y: number; w: number; h: number } | null };

/**
 * The whole story as one picture, p = scroll progress 0..1:
 *   0.00–0.30  agents read the web: source tiles round you, a swarm streaming in, pages turning into cards
 *   0.28–0.44  the cards become the people you know, the network grows out to one hop and outside
 *   0.42–0.60  the route draws itself: you → a friend → the door
 *   0.62–1.00  the camera moves onto the friend and the door; the message writes itself beside them (HTML)
 */
export function drawStory(ctx: CanvasRenderingContext2D, { p, t, w, h, pages, still, card: msg }: StoryInput) {
  const small = w < 700;
  const F = fontFamily();
  // the stage: everything above the title block
  const top = small ? 66 : 74, bot = h - (small ? 150 : 140);
  const cx = w / 2, cy = (top + bot) / 2;
  const ry = (bot - top) / 2, rx = Math.min(w / 2 - (small ? 22 : 70), ry * (small ? 1 : 1.75));
  const U = Math.min(rx, ry);

  // faint dot grid for texture
  ctx.save();
  ctx.fillStyle = 'rgba(20,20,30,0.055)';
  const g = small ? 22 : 28;
  for (let yy = g / 2; yy < h; yy += g) for (let xx = g / 2; xx < w; xx += g) ctx.fillRect(xx - 0.75, yy - 0.75, 1.5, 1.5);
  ctx.restore();

  // phases
  const p1 = clamp(p / 0.3); // beat 1 progress
  const m = easeIO(clamp((p - 0.27) / 0.15)); // beat 1 → network
  const grow2 = (j: number, n: number) => ease(clamp((p - 0.33 - (j / n) * 0.06) / 0.07));
  const grow3 = (j: number, n: number) => ease(clamp((p - 0.37 - (j / n) * 0.06) / 0.07));
  const r1 = ease(clamp((p - 0.43) / 0.08)), r2 = ease(clamp((p - 0.51) / 0.08));
  const k3 = easeIO(clamp((p - 0.6) / 0.14)); // camera onto the route

  // camera: a zoom about the stage centre plus a shift that puts the friend and the door on the left (phone: top)
  const friendN = NODES[1 + FRIEND].n;
  const focus = { x: (friendN.x + DOOR.x) / 2, y: (friendN.y + DOOR.y) / 2 };
  const z3 = small ? 1.18 : 1.15;
  const want = small ? { x: w * 0.5, y: top + (h * 0.56 - top) * 0.42 } : { x: Math.max(w * 0.34, 380), y: cy };
  const dx3 = want.x - (cx + focus.x * rx * z3), dy3 = want.y - (cy + focus.y * ry * z3);
  const z = lerp(1, z3, k3), dx = lerp(0, dx3, k3), dy = lerp(0, dy3, k3);
  const X = (n: Pt): Pt => ({ x: cx + n.x * rx * z + dx, y: cy + n.y * ry * z + dy });

  const T = small ? 44 : Math.max(52, Math.min(86, ry * 0.24));
  const R0 = small ? 30 : Math.max(34, Math.min(58, ry * 0.15));
  const you = X(NODES[0].n);
  const a1 = 1 - m; // beat 1 elements fade as the network takes over

  // ---- beat 1: tiles, swarm, cards ----
  const tiles = TILE_AT.map((n) => X({ x: n.x * (1 + 0.22 * m), y: n.y * (1 + 0.22 * m) }));
  if (a1 > 0) {
    // faint guide arcs from every tile to you
    ctx.save(); ctx.strokeStyle = `rgba(20,20,30,${0.06 * a1})`; ctx.lineWidth = 1; ctx.setLineDash([2, 5]);
    tiles.forEach((s, i) => { const c = bow(s, you, (i % 2 ? 0.22 : -0.22)); ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.quadraticCurveTo(c.x, c.y, you.x, you.y); ctx.stroke(); });
    ctx.restore();
    // the swarm: agents leave each tile and stream into you along curved paths, with short trails
    const N = small ? 96 : 180;
    const live = 0.35 + 0.65 * clamp(p1 * 1.4);
    for (let k = 0; k < N; k++) {
      if (hash(k + 7) > live) continue;
      const i = k % SOURCES.length, s = tiles[i];
      const bend = (hash(k) - 0.5) * 0.9 + (i % 2 ? 0.2 : -0.2);
      const c = bow(s, you, bend);
      const period = 2300 + hash(k + 3) * 1700;
      const q = ((t / period + hash(k + 11)) % 1);
      const e = q * q * (3 - 2 * q);
      const orange = hash(k + 19) > 0.22;
      for (let tr = 4; tr >= 0; tr--) {
        const qq = Math.max(0, e - tr * 0.022);
        const pt = bez(s, c, you, qq);
        const fade = (1 - tr / 5) * a1 * (q < 0.08 ? q / 0.08 : q > 0.93 ? (1 - q) / 0.07 : 1);
        ctx.fillStyle = orange ? `rgba(${ORANGE},${0.85 * fade})` : `rgba(40,40,50,${0.45 * fade})`;
        ctx.beginPath(); ctx.arc(pt.x, pt.y, (small ? 1.6 : 2.1) * (1 - tr * 0.12), 0, TAU); ctx.fill();
      }
    }
    // agents reading at each tile: small dots orbiting it
    tiles.forEach((s, i) => {
      for (let j = 0; j < 3; j++) {
        const a = t / (900 + j * 260) + i + (j * TAU) / 3;
        ctx.fillStyle = `rgba(${ORANGE},${0.8 * a1})`;
        ctx.beginPath(); ctx.arc(s.x + Math.cos(a) * T * 0.72, s.y + Math.sin(a) * T * 0.72, small ? 1.6 : 2.2, 0, TAU); ctx.fill();
      }
    });
    tiles.forEach((s, i) => tile(ctx, SOURCES[i], s.x, s.y, T * (1 - 0.3 * m), clamp((Math.sin(t / 520 + i * 2.1) - 0.35) / 0.65), a1, true));
  }

  // ---- the network: ties, tier rings (their names are drawn last, over the people) ----
  const tierLabels: (() => void)[] = [];
  const pos = NODES.map((o) => X(o.n));
  const dimOthers = 1 - 0.55 * clamp((p - 0.42) / 0.06) - 0.25 * k3;
  if (m > 0) {
    // tier rings with their names
    const rings: [number, number, string][] = [[0.5, 0.5, 'known'], [0.75, 0.74, 'one hop'], [0.98, 0.95, 'outside']];
    rings.forEach(([kx, ky, label], j) => {
      const a = (j === 0 ? m : j === 1 ? grow2(0, 1) : grow3(0, 1)) * (1 - k3);
      if (a <= 0) return;
      ctx.save(); ctx.strokeStyle = `rgba(20,20,30,${0.08 * a})`; ctx.lineWidth = 1; ctx.setLineDash([3, 6]);
      ctx.beginPath(); ctx.ellipse(cx + dx, cy + dy, kx * rx * z, ky * ry * z, 0, 0, TAU); ctx.stroke(); ctx.restore();
      const lp = X(polar(small ? -118 : -112, kx, ky));
      tierLabels.push(() => pill(ctx, label, lp.x, lp.y, small ? 10 : 11.5, a, 'soft'));
    });
    // ties
    ctx.save(); ctx.lineWidth = 1.2;
    NODES.forEach((o, j) => {
      if (o.parent < 0) return;
      const a = o.tier === 1 ? m : o.tier === 2 ? grow2(j, NODES.length) : grow3(j, NODES.length);
      if (a <= 0) return;
      const A = pos[o.parent], B = pos[j];
      ctx.strokeStyle = `rgba(20,20,30,${(o.tier === 3 ? 0.07 : 0.13) * a * dimOthers})`;
      ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.lineTo(lerp(A.x, B.x, a), lerp(A.y, B.y, a)); ctx.stroke();
    });
    ctx.restore();
  }

  // ---- beat 1 cards: pages fly out of the tiles, flip to show the line about you, and settle round you ----
  const nCards = small ? 4 : 6;
  const slotOf = (j: number) => (small ? [0, 2, 3, 5][j] : j);
  for (let j = 0; j < nCards; j++) {
    const slot = slotOf(j);
    const c = ease(clamp((p1 - 0.08 - j * 0.11) / 0.26)); // scroll-driven travel
    if (c <= 0 || a1 <= 0) continue;
    const srcI = [0, 1, 2, 4, 5, 7][slot] ?? slot;
    const from = tiles[srcI], to = pos[1 + slot];
    const ctl = bow(from, to, 0.3, you);
    const at = bez(from, ctl, to, c);
    const bob = still ? 0 : Math.sin(t / 1100 + j) * 3 * c;
    const cw = (small ? 62 : Math.max(88, Math.min(128, rx * 0.2))) * lerp(0.45, 1, c) * (1 - 0.85 * m);
    card(ctx, SOURCES[srcI], at.x, at.y + bob, cw, clamp(c * 1.15), a1 * clamp(c * 4), j * 5 + 1);
  }

  // ---- people ----
  const order = NODES.map((_, j) => j).sort((a, b) => NODES[b].tier - NODES[a].tier);
  order.forEach((j) => {
    const o = NODES[j], at = pos[j];
    if (o.tier === 0) return;
    const isFriend = j === 1 + FRIEND;
    const a = o.tier === 1 ? ease(clamp((m - 0.35) / 0.65)) : o.tier === 2 ? grow2(j, NODES.length) : grow3(j, NODES.length);
    if (a <= 0) return;
    const base = o.tier === 1 ? R0 * 0.62 : o.tier === 2 ? R0 * 0.5 : R0 * 0.4;
    const r = base * z * (isFriend ? lerp(1, 1.3, r1) : 1) * (0.5 + 0.5 * a);
    const alpha = a * (isFriend ? 1 : (o.tier === 3 ? 0.6 : 1) * dimOthers);
    person(ctx, at.x, at.y, r, alpha, isFriend && r1 >= 1 ? 'lit' : null);
  });

  tierLabels.forEach((f) => f());

  // ---- the route: you → friend → the door ----
  const D = X(DOOR), Fp = pos[1 + FRIEND];
  arc(ctx, you, Fp, r1, 1, 0.22, undefined, small ? 2.6 : 3.2);
  arc(ctx, Fp, D, r2, 1, 0.22, undefined, small ? 2.6 : 3.2);
  if (r2 >= 1 && !still) {
    // a light keeps travelling the route once it is drawn
    const q = (t / 2400) % 1;
    const pt = q < 0.5 ? bez(you, bow(you, Fp, 0.22), Fp, q * 2) : bez(Fp, bow(Fp, D, 0.22), D, (q - 0.5) * 2);
    ctx.fillStyle = `rgba(${ORANGE},0.25)`; ctx.beginPath(); ctx.arc(pt.x, pt.y, 9, 0, TAU); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(pt.x, pt.y, 3, 0, TAU); ctx.fill();
  }
  const ds = (small ? 12 : 16) * z;
  const ca = clamp((p - 0.67) / 0.06);
  if (msg && ca > 0) {
    // the door's ask: a dotted orange lead from the door into the message card
    const end = small ? { x: Math.max(msg.x + 30, Math.min(msg.x + msg.w - 30, D.x)), y: msg.y } : { x: msg.x, y: msg.y + msg.h - 14 };
    const st = small ? { x: D.x, y: D.y + ds * 2.6 } : { x: D.x + ds * 1.4, y: D.y };
    ctx.save(); ctx.globalAlpha = ca; ctx.strokeStyle = `rgba(${ORANGE},0.8)`; ctx.lineWidth = 2; ctx.setLineDash([2, 6]); ctx.lineCap = 'round';
    ctx.lineDashOffset = still ? 0 : -t / 60;
    const c = small ? { x: (st.x + end.x) / 2, y: (st.y + end.y) / 2 } : { x: (st.x + end.x) / 2, y: Math.max(st.y, end.y) + 40 };
    ctx.beginPath(); ctx.moveTo(st.x, st.y); ctx.quadraticCurveTo(c.x, c.y, end.x, end.y); ctx.stroke();
    ctx.restore();
  }
  beacon(ctx, D.x, D.y, ds, r2);
  if (r2 > 0) pill(ctx, 'HackAI', D.x, D.y + ds * 1.9, small ? 11 : 12.5, r2, 'ink');
  if (r1 > 0.6) pill(ctx, 'Maya', Fp.x, Fp.y + R0 * 0.62 * z * 1.3 + (small ? 15 : 18), small ? 11 : 12.5, clamp((r1 - 0.6) / 0.4), 'ink');

  // ---- you, last so it sits on top ----
  const youR = R0 * z * lerp(1, 0.85, m);
  if (a1 > 0) {
    // the glow of pages arriving
    const gl = ctx.createRadialGradient(you.x, you.y, 0, you.x, you.y, youR * 2.6);
    gl.addColorStop(0, `rgba(${ORANGE},${0.22 * a1 * (0.7 + 0.3 * Math.sin(t / 500))})`); gl.addColorStop(1, `rgba(${ORANGE},0)`);
    ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(you.x, you.y, youR * 2.6, 0, TAU); ctx.fill();
  }
  person(ctx, you.x, you.y, youR, 1, 'me');
  pill(ctx, 'You', you.x, you.y + youR + (small ? 16 : 20), small ? 11 : 13, 1, 'orange');
  // the counter under you: Doors' real count of pages read, ticking up with the scroll
  if (pages != null && a1 > 0) {
    const n = Math.round(pages * ease(p1));
    ctx.save(); ctx.globalAlpha = a1;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillStyle = INK; ctx.font = `750 ${small ? 18 : 24}px ${F}`;
    const cyN = you.y + youR + (small ? 34 : 42);
    ctx.fillText(n.toLocaleString('en-CA'), you.x, cyN);
    ctx.fillStyle = '#8a8a94'; ctx.font = `600 ${small ? 10 : 11.5}px ${F}`;
    ctx.fillText('pages read', you.x, cyN + (small ? 21 : 28));
    ctx.restore();
  }
  void U;
}

/** The fixed progress each beat shows as a still frame under reduced motion. */
export const STILL_P = [0.24, 0.58, 1];
