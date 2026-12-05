import { sql } from '../packages/core/src/index';
const db = sql();
const t = Date.now();
const r = await Promise.race([
  Promise.all(Array.from({ length: 200 }, (_, i) => db`select ${i}::int as i`)).then(() => 'ok'),
  new Promise((r) => setTimeout(() => r('TIMEOUT'), 20000)),
]);
console.log('200 concurrent', r, Date.now() - t, 'ms');
process.exit(0);
