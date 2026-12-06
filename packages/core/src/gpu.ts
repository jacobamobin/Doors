import type { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

/**
 * The TELUS GPU endpoint (Qwen, OpenAI-compatible, reached at QWEN_BASE_URL). One limiter per process owns how many calls are in flight.
 * Lanes: `live` (structural extraction and a signed-in user's swarm) and `answer` (chat questions) go first; `batch` only takes what they leave.
 * Fallback ladder: on trouble (busy 409/429, 5xx, timeouts, p95 over 20 s) the width halves down to the floor; it recovers slowly, 8 slots per 10 s clean.
 * Never falls back to OpenRouter and never retries a call.
 */
export type Lane = 'live' | 'answer' | 'batch';
export const RAN_ON = 'TELUS GPU';

export class GpuDown extends Error { override name = 'GpuDown'; }
export class GpuBusy extends Error { override name = 'GpuBusy'; }

export interface LimiterOpts { cap: number; start?: number; floor?: number; recoverMs?: number; p95Ms?: number; now?: () => number }

export class GpuLimiter {
  readonly cap: number; readonly floor: number;
  width: number;
  inflight = 0;
  liveRuns = 0;
  private recoverMs: number; private p95Ms: number; private now: () => number;
  private lastTrouble = -Infinity; private lastChange = -Infinity;
  private lat: number[] = [];
  private waiting: { lane: Lane; go: () => void }[] = [];
  constructor(o: LimiterOpts) {
    this.cap = Math.max(1, o.cap); this.floor = Math.min(this.cap, o.floor ?? 8); this.width = Math.min(this.cap, o.start ?? this.cap);
    this.recoverMs = o.recoverMs ?? 10_000; this.p95Ms = o.p95Ms ?? 20_000; this.now = o.now ?? Date.now;
  }
  /** Width one live run may use: everything for one user, an even split with a floor of 8 for several. Never above maxWidth. */
  runWidth(maxWidth = 128): number {
    const runs = Math.max(1, this.liveRuns);
    return Math.max(Math.min(this.floor, maxWidth), Math.min(maxWidth, Math.floor(this.width / runs)));
  }
  /** Batch work takes a slot only when no live run is going and nobody live is waiting. */
  private canStart(lane: Lane) {
    if (this.inflight >= Math.min(this.width, this.cap - this.external)) return false;
    if (lane === 'batch') return this.liveRuns === 0 && !this.waiting.some((w) => w.lane !== 'batch');
    return true;
  }
  private pump() {
    // Live and answer waiters first, in arrival order; batch after.
    for (const pass of [false, true]) {
      for (let i = 0; i < this.waiting.length; ) {
        const w = this.waiting[i];
        if ((w.lane === 'batch') !== pass || !this.canStart(w.lane)) { i++; continue; }
        this.waiting.splice(i, 1); this.inflight++; w.go();
      }
    }
  }
  /** Waits for a slot; the returned function gives it back. */
  async acquire(lane: Lane): Promise<() => void> {
    const ahead = lane === 'batch' ? this.waiting.length > 0 : this.waiting.some((w) => w.lane !== 'batch');
    if (this.canStart(lane) && !ahead) this.inflight++;
    else await new Promise<void>((go) => { this.waiting.push({ lane, go }); this.pump(); });
    let done = false;
    return () => { if (done) return; done = true; this.inflight--; this.pump(); };
  }
  /** Non-blocking: a slot now or null (the swarm's slots use this so they never queue behind the ladder). */
  tryAcquire(lane: Lane): (() => void) | null {
    if (!this.canStart(lane) || (lane === 'batch' && this.waiting.length)) return null;
    this.inflight++;
    let done = false;
    return () => { if (done) return; done = true; this.inflight--; this.pump(); };
  }
  /** Why the width last halved or was clamped, and when (for the run's width row). */
  lastTroubleReason: string | null = null;
  trouble(reason = 'busy') {
    const t = this.now();
    this.lastTrouble = t;
    // One burst of busy answers is one signal: halve at most once every 3 s.
    if (t - this.lastChange < 3000) return;
    const next = Math.max(this.floor, Math.floor(this.width / 2));
    if (next !== this.width) { this.width = next; this.lastChange = t; this.lastTroubleReason = `${reason} at ${new Date().toISOString().slice(11, 19)}Z: width ${next * 2} -> ${next}`; }
  }
  ok(ms: number) {
    this.lat.push(ms); if (this.lat.length > 50) this.lat.shift();
    if (this.lat.length >= 10 && this.p95() > this.p95Ms) { const p = this.p95(); this.lat = []; this.trouble(`p95 ${(p / 1000).toFixed(1)} s over ${this.p95Ms / 1000} s`); return; }
    const t = this.now();
    if (this.width < this.cap && t - this.lastTrouble >= this.recoverMs && t - this.lastChange >= this.recoverMs) {
      this.width = Math.min(this.cap, this.width + 8); this.lastChange = t; this.pump();
    }
  }
  /** Hard drop (e.g. the endpoint said model_in_use: other people need the GPU). Recovers through the normal ladder. */
  clamp(n: number, reason: string) {
    const t = this.now(); this.lastTrouble = t; this.lastChange = t;
    if (this.width > n) { this.width = Math.max(1, n); this.clampedFor = reason; this.lastTroubleReason = `${reason} at ${new Date().toISOString().slice(11, 19)}Z: clamped to ${n}`; }
  }
  clampedFor: string | null = null;
  /** Slots another process on this endpoint holds (the collector's heartbeat), so our total stays within the cap. */
  external = 0;
  p95() { const s = [...this.lat].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] : 0; }
  live(delta: 1 | -1) { this.liveRuns = Math.max(0, this.liveRuns + delta); this.pump(); }
}

/** The endpoint's slots: 64 per GPU, 128 in all (Model Hub is shared: our total never goes above this). */
export const GPU_CAP = Number(process.env.GPU_CAP ?? 128);
/** The overnight batch's polite share (it also yields fully to any live run). */
export const BATCH_WIDTH = Number(process.env.BATCH_WIDTH ?? 48);
/** Starts at 64 (clean in the bench) and climbs 8 slots per 10 s clean towards the cap. */
export const gpu = new GpuLimiter({ cap: GPU_CAP, start: Number(process.env.GPU_START ?? 64) });

export interface GpuResult<T> { value: T; promptTokens: number; completionTokens: number; model: string; ms: number }
const model = () => process.env.QWEN_MODEL ?? 'qwen';
export const gpuModel = model;
export const gpuConfigured = () => !!process.env.QWEN_BASE_URL;

/** Process-wide token and call counters (printed by the batch and the bench). */
export const gpuStats = { calls: 0, failed: 0, busy: 0, promptTokens: 0, completionTokens: 0, model: null as string | null };
/** What the launch screen says about the hardware (config, not measured). */
export const gpuLabel = () => process.env.SWARM_GPU_LABEL ?? '2× NVIDIA H200, Canada (TELUS)';

function parseJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(t);
}

/**
 * One structured call on the TELUS GPU: temperature 0, JSON matching the zod schema, "do not invent anything not in the text".
 * Throws GpuDown when the endpoint is unreachable or unset, GpuBusy on 409/429/5xx/timeouts (the ladder halves), or an Error on bad output.
 */
export async function gpuCall<T>(schema: z.ZodType<T>, instruction: string, text: string, o: { lane: Lane; timeoutMs?: number; maxTokens?: number; held?: boolean; fetchImpl?: typeof fetch; limiter?: GpuLimiter } = { lane: 'live' }): Promise<GpuResult<T>> {
  const base = process.env.QWEN_BASE_URL;
  if (!base) throw new GpuDown('QWEN_BASE_URL is not set');
  const lim = o.limiter ?? gpu;
  const release = o.held ? () => {} : await lim.acquire(o.lane);
  const jsonSchema = JSON.stringify(zodToJsonSchema(schema, { $refStrategy: 'none' }));
  const system = `${instruction}\n\nReturn only a JSON object that matches this JSON Schema. Use null for unknown values. Do not invent anything not in the text.\n${jsonSchema}`;
  const t0 = Date.now();
  let res: Response;
  try {
    res = await (o.fetchImpl ?? fetch)(`${base.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.QWEN_API_KEY ?? 'local'}` },
      body: JSON.stringify({ model: model(), temperature: 0, max_tokens: o.maxTokens ?? 900, response_format: { type: 'json_object' }, reasoning_effort: 'none',
        messages: [{ role: 'system', content: system }, { role: 'user', content: text.slice(0, 24_000) }] }),
      signal: AbortSignal.timeout(o.timeoutMs ?? 60_000),
    });
  } catch (e) {
    release();
    const name = (e as Error)?.name;
    if (name === 'TimeoutError' || name === 'AbortError') { lim.trouble('call timed out'); gpuStats.busy++; throw new GpuBusy('timed out'); }
    gpuStats.failed++;
    throw new GpuDown(`unreachable: ${String((e as Error)?.cause ?? e).slice(0, 120)}`);
  }
  const ms = Date.now() - t0;
  if (res.status === 409 || res.status === 429 || res.status >= 500) { release(); lim.trouble(`HTTP ${res.status}`); gpuStats.busy++; throw new GpuBusy(`HTTP ${res.status}`); }
  if (!res.ok) { release(); gpuStats.failed++; throw new Error(`HTTP ${res.status}`); }
  const j = (await res.json().catch(() => null)) as { model?: string; usage?: { prompt_tokens?: number; completion_tokens?: number }; choices?: { message?: { content?: string } }[] } | null;
  release();
  lim.ok(ms);
  const promptTokens = j?.usage?.prompt_tokens ?? 0, completionTokens = j?.usage?.completion_tokens ?? 0;
  gpuStats.calls++; gpuStats.promptTokens += promptTokens; gpuStats.completionTokens += completionTokens;
  if (j?.model) gpuStats.model = j.model;
  const content = j?.choices?.[0]?.message?.content ?? '';
  let parsed: z.SafeParseReturnType<unknown, T>;
  try { parsed = schema.safeParse(parseJson(content)); } catch { gpuStats.failed++; throw Object.assign(new Error('model output was not JSON'), { promptTokens, completionTokens }); }
  if (!parsed.success) { gpuStats.failed++; throw Object.assign(new Error(`model output did not match the schema: ${parsed.error.issues[0]?.path.join('.')}`), { promptTokens, completionTokens }); }
  return { value: parsed.data, promptTokens, completionTokens, model: j?.model ?? model(), ms };
}
