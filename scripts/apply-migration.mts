// Usage: tsx scripts/apply-migration.mts supabase/migrations/0008_city_posts.sql   Runs one migration file directly (idempotent files only).
import { readFileSync } from 'node:fs';
import { sql } from '../packages/core/src/index';
const db = sql();
await db.unsafe(readFileSync(process.argv[2], 'utf8'));
console.log('applied', process.argv[2]);
await db.end();
