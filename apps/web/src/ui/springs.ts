/**
 * Real spring curves for CSS: integrate a damped spring's step response and encode it as a CSS
 * `linear()` easing, so DOM transitions overshoot and settle like the world's springs do.
 */
export function springEasing(stiffness: number, damping: number, mass = 1): { easing: string; ms: number } {
  const dt = 1 / 240;
  let x = 0, v = 0, t = 0;
  const pts: number[] = [];
  let settled = 0;
  while (t < 3) {
    const a = (stiffness * (1 - x) - damping * v) / mass;
    v += a * dt;
    x += v * dt;
    t += dt;
    pts.push(x);
    if (Math.abs(1 - x) < 0.002 && Math.abs(v) < 0.01) {
      if (++settled > 12) break;
    } else settled = 0;
  }
  const n = 48;
  const out: string[] = ['0'];
  for (let i = 1; i <= n; i++) out.push(pts[Math.min(pts.length - 1, Math.round((i / n) * (pts.length - 1)))].toFixed(4));
  out[out.length - 1] = '1';
  return { easing: `linear(${out.join(', ')})`, ms: Math.round(t * 1000) };
}

export function installSprings(root: HTMLElement) {
  const set = (name: string, s: { easing: string; ms: number }) => {
    root.style.setProperty(`--${name}`, s.easing);
    root.style.setProperty(`--${name}-ms`, `${s.ms}ms`);
  };
  set('spring-pop', springEasing(320, 18)); // lively overshoot: chips, cards arriving
  set('spring-soft', springEasing(170, 22)); // panels and layout
  set('spring-snap', springEasing(520, 40)); // hover and press feedback, no wobble
}
