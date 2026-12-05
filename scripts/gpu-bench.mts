// Usage: tsx --env-file=.env scripts/gpu-bench.mts [8,16,32,64,96]
// Fires N concurrent reader calls at the TELUS endpoint (stored Devpost project pages, two waves per level) and prints
// tokens/s and p50/p95 latency per level, so GPU_CAP can be set at the knee. Uses the resident model only.
import { GpuLimiter, gpuCall, sql } from '../packages/core/src/index';
import { readerSchema, READER_PROMPT, pageText } from '../packages/core/src/agentroles';

const levels = (process.argv[2] ?? '8,16,32,64,96').split(',').map(Number);
const db = sql();
const pages = await db<{ url: string; title: string; markdown: string }[]>`select url, title, markdown from sources where url like 'https://devpost.com/software/%' and length(markdown) > 1500 order by md5(url) limit ${Math.max(...levels) * 2}`;
await db.end();
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0; };
console.log('level  calls  ok  busy  tok/s  completion tok/s  p50 ms  p95 ms  wall s');
for (const n of levels) {
  const lim = new GpuLimiter({ cap: n, floor: n });
  const lat: number[] = []; let tok = 0, ctok = 0, ok = 0, busy = 0;
  const t0 = Date.now();
  await Promise.all(pages.slice(0, n * 2).map(async (p) => {
    try {
      const r = await gpuCall(readerSchema, READER_PROMPT, pageText(p), { lane: 'live', limiter: lim, timeoutMs: 90_000 });
      lat.push(r.ms); tok += r.promptTokens + r.completionTokens; ctok += r.completionTokens; ok++;
    } catch (e) { if ((e as Error).name === 'GpuBusy' || /HTTP|timed/.test(String(e))) busy++; else ok++; }
  }));
  const wall = (Date.now() - t0) / 1000;
  console.log([n, n * 2, ok, busy, Math.round(tok / wall), Math.round(ctok / wall), pct(lat, 0.5), pct(lat, 0.95), wall.toFixed(1)].join('  '));
}
