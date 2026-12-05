// Usage: pnpm enqueue <kind> <key> '<payload json>' [sessionId]
// Creates a throwaway session (unless one is given) and enqueues one job on it.
import { PgJobStore, enqueue, sql } from '../packages/core/src/index';

const [kind, key, payloadJson = '{}', given] = process.argv.slice(2);
if (!kind || !key) throw new Error('usage: enqueue <kind> <key> [payload json] [sessionId]');
const db = sql();
let sessionId = given;
if (!sessionId) {
  const [s] = await db`insert into sessions (name_input, accepted_terms_at, status) values ('enqueue script', now(), 'building') returning id`;
  sessionId = s.id as string;
}
const out = await enqueue(new PgJobStore(), sessionId, { kind: kind as never, key, payload: JSON.parse(payloadJson) }, 0);
console.log(JSON.stringify({ sessionId, outcome: out }));
await db.end();
