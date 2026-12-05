// Usage: tsx scripts/dedupe-judges.mts   Hides judge rows that duplicate a person already known under the same name and stated role (soft: hidden, not deleted).
import { sql, hidePerson } from '../packages/core/src/index';
const db = sql();
const judges = await db`select id, name, headline from people where public_role like 'Judge%' and devpost is null and github is null and luma_id is null and not hidden`;
let n = 0;
for (const j of judges) {
  const [o] = await db`select id from people where lower(name) = lower(${j.name}) and id <> ${j.id} and not hidden and (luma_id is not null or devpost is not null or github is not null) and (lower(public_role) = lower(${j.headline ?? ''}) or lower(headline) = lower(${j.headline ?? ''}))`;
  if (o) { await hidePerson(j.id); n++; console.log('hid duplicate', j.name); }
}
console.log('hidden', n);
await db.end();
