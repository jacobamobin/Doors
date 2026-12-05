// Usage: tsx scripts/rerun.mts <kind>   Puts finished jobs of one kind back to pending through the queue store (e.g. after a handler fix).
import { PgJobStore, sql } from '../packages/core/src/index';

const kind = process.argv[2];
if (!kind) throw new Error('usage: rerun <kind>');
const store = new PgJobStore();
const rows = await sql()`select id from jobs where kind = ${kind} and status in ('done', 'dead', 'running')`;
for (const r of rows) await store.reset(r.id as string);
console.log(`reset ${rows.length} ${kind} jobs`);
await sql().end();
