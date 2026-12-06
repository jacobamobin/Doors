import { AsyncLocalStorage } from 'node:async_hooks';
import postgres from 'postgres';

type Client = ReturnType<typeof postgres>;
let client: Client | null = null;

/**
 * The Supabase transaction pooler stops answering when more than about 20 queries are in flight at once
 * (observed Dec 5: 24 simultaneous `select 1` never return, 16 do). Tagged-template queries therefore wait
 * for one of LIMIT slots before they are sent.
 */
// Bulk scripts (anything started from /scripts/) are background citizens: 2 queries in flight and a pool of 3, so the web server and the worker
// keep their share of the pooler. Set DB_INFLIGHT / DB_POOL to override (the timing scripts do).
const IS_SCRIPT = /[\\/]scripts[\\/]/.test(process.argv[1] ?? '');
let LIMIT = Number(process.env.DB_INFLIGHT ?? (IS_SCRIPT ? 2 : 8));
const BASE_LIMIT = LIMIT;
/** Narrows (or restores, with no argument) this process's queries in flight: the collector drops to 1 while a live session runs. */
export function setDbInflight(n = BASE_LIMIT) { LIMIT = Math.max(1, n); while (active < LIMIT && waiting.length) { waiting.shift()!(); } }
let active = 0;
const waiting: (() => void)[] = [];
// Interactive work (the worker's job claims, a name lookup a person is waiting on) jumps the queue: a live swarm run can hold hundreds of
// queued queries, and a claim behind them waited 85-130 s (Dec 6). Priority queries still share the same LIMIT.
const urgent: (() => void)[] = [];
const prio = new AsyncLocalStorage<boolean>();
/** Runs `fn` with every query it makes ahead of normal queries waiting for a database slot. */
export function withDbPriority<T>(fn: () => Promise<T>): Promise<T> { return prio.run(true, fn); }
async function slot<T>(fn: () => PromiseLike<T>): Promise<T> {
  if (active >= LIMIT) await new Promise<void>((r) => (prio.getStore() ? urgent : waiting).push(r));
  active++;
  try { return await fn(); } finally { active--; (urgent.shift() ?? waiting.shift())?.(); }
}

const READONLY = process.env.DB_READONLY === '1';
const WRITE_RE = /\b(?:insert\s+into|update\s+\w+\s+(?:\w+\s+)?set|delete\s+from|create|alter|drop|truncate)\b|\bfor update\b/i;

function limited(real: Client): Client {
  return new Proxy(real, {
    apply(target, thisArg, args: unknown[]) {
      const isTag = Array.isArray(args[0]) && 'raw' in (args[0] as object);
      if (!isTag) return Reflect.apply(target, thisArg, args); // helpers such as sql(rows)
      let p: Promise<unknown> | null = null;
      // DB_READONLY=1 (QA runs against the live database): any write is refused before it is sent.
      const write = READONLY && WRITE_RE.test((args[0] as string[]).join(' '));
      const run = () => (p ??= write ? Promise.reject(new Error('DB_READONLY: write refused')) : slot(() => Reflect.apply(target, thisArg, args) as PromiseLike<unknown>));
      return {
        then: (a?: (v: unknown) => unknown, b?: (e: unknown) => unknown) => run().then(a, b),
        catch: (b?: (e: unknown) => unknown) => run().catch(b),
        finally: (f?: () => void) => run().finally(f),
      };
    },
    get(target, prop) {
      const v = Reflect.get(target, prop);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

/** One shared Postgres client. `prepare: false` is required by the Supabase transaction pooler. */
export function sql(): Client {
  if (!client) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    client = limited(postgres(url, { prepare: false, max: Number(process.env.DB_POOL ?? (IS_SCRIPT ? 3 : 8)), idle_timeout: 20, connect_timeout: 15 }));
  }
  return client;
}
