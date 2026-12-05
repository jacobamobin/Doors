// Applies every file in supabase/migrations in name order. Each file must be safe to re-run.
import { readdirSync, readFileSync } from 'node:fs';
import postgres from 'postgres';

const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 });
const dir = new URL('../supabase/migrations/', import.meta.url);
for (const f of readdirSync(dir).sort()) {
  await sql.unsafe(readFileSync(new URL(f, dir), 'utf8'));
  console.log('applied', f);
}
await sql.end();
