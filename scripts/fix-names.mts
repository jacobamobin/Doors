// Usage: tsx scripts/fix-names.mts   Re-derives display names of people with a Devpost username (title case, username-plus-surname). Prints how many changed.
import { sql, renamePerson, tidyName } from '../packages/core/src/index';
const db = sql();
const rows = await db`select id, name, devpost from people where devpost is not null`;
let n = 0;
const changed: string[] = [];
for (const r of rows) {
  const t = tidyName(r.name, r.devpost);
  if (t !== r.name) { await renamePerson(r.id, t); n++; if (changed.length < 12) changed.push(`${r.name} -> ${t}`); }
}
console.log(`checked ${rows.length}, changed ${n}`);
console.log(changed.join('\n'));
await db.end();
