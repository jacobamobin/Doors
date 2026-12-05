import postgres from 'postgres';

let client: ReturnType<typeof postgres> | null = null;

/** One shared Postgres client. `prepare: false` is required by the Supabase transaction pooler. */
export function sql() {
  if (!client) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    client = postgres(url, { prepare: false, max: Number(process.env.DB_POOL ?? 10), idle_timeout: 20 });
  }
  return client;
}
