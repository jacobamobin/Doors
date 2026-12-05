import { sql } from '@rooms/core';

const db = sql();
const [{ now }] = await db`select now()`;
console.log('worker up', now);

let stopping = false;
process.on('SIGTERM', () => (stopping = true));
process.on('SIGINT', () => (stopping = true));

// The claim loop arrives with the job queue (plan task 3).
while (!stopping) await new Promise((r) => setTimeout(r, 1000));
await db.end();
console.log('worker stopped');
