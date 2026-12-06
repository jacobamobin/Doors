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
async function slot<T>(fn: () => PromiseLike<T>): Promise<T> {
  if (active >= LIMIT) await new Promise<void>((r) => waiting.push(r));
  active++;
  try { return await fn(); } finally { active--; waiting.shift()?.(); }
}

function limited(real: Client): Client {
  return new Proxy(real, {
    apply(target, thisArg, args: unknown[]) {
      const isTag = Array.isArray(args[0]) && 'raw' in (args[0] as object);
      if (!isTag) return Reflect.apply(target, thisArg, args); // helpers such as sql(rows)
      let p: Promise<unknown> | null = null;
      const run = () => (p ??= slot(() => Reflect.apply(target, thisArg, args) as PromiseLike<unknown>));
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
