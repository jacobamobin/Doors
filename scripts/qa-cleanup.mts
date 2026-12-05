// Usage: tsx scripts/qa-cleanup.mts   One-off clean-up of QA side effects through code paths (nothing deleted).
import { PgJobStore, sql, unhidePerson, unconfirmBetween } from '../packages/core/src/index';
const db = sql();
await unhidePerson('f549f75b-f9c8-4dfd-a5b2-7fd0dba668c0');
const ppl = await db`select id, name from people where name in ('Aathithya Ananth', 'Benjamin deCosta')`;
const a = ppl.find((p) => p.name === 'Aathithya Ananth'), b = ppl.find((p) => p.name === 'Benjamin deCosta');
if (a && b) await unconfirmBetween(a.id, b.id);
const store = new PgJobStore();
const junk = await db`select id from jobs where status <> 'dead' and (dedupe_key in ('web_page:https://example.com/foo', 'web_page:http://169.254.169.254/latest') or (kind = 'place_research' and (dedupe_key = 'place_research:zzz' or dedupe_key like 'place_research:0000%')))`;
for (const j of junk) await store.failJob(j.id, 'QA test job', 1);
console.log('unhid 1, unconfirmed', a && b ? 1 : 0, 'junk jobs marked dead', junk.length);
await db.end();
