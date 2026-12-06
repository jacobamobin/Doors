// Seeds SAMPLE StreetPass encounters for Jacob's demo (Devpost jacobamobin), flagged demo = true, and pins his own photo.
// Only people who are genuinely recorded at the same event in our data are used (hosts, people in public posts from the event, and
// teammates who submitted at that hackathon); each one is checked against the edges table and skipped if the record is not there.
// Sample rows are returned with demo: true and the UI tags them "sample", so nothing here is presented as a real record.
// Idempotent: re-running replaces Jacob's sample rows. `--clear` removes every sample row and sample opt-in.
//   DB_INFLIGHT=2 DB_POOL=2 apps/worker/node_modules/.bin/tsx --env-file=.env scripts/streetpass-demo.mts [--clear]
import { sql, forgetGraphs } from '../packages/core/src/index';

const db = sql();
const clear = process.argv.includes('--clear');

const [me] = await db`select id, name from people where lower(devpost) = 'jacobamobin' order by created_at limit 1`;
if (!me) throw new Error('No person with Devpost jacobamobin');

// Jacob's own photo (served from apps/web/public), pinned so ingests keep it.
await db`update people set photo_url = '/people/jacob-mobin.jpg', photo_pinned = true where id = ${me.id}`;

const gone = await db`delete from streetpass_encounters where demo returning id`;
await db`delete from streetpass_optin where demo`;
console.log(`cleared ${gone.length} sample encounters`);
if (clear) { forgetGraphs(); await db.end(); process.exit(0); }

// who, event (exact name), first seen (Toronto time with offset), minutes, separate times
const PLAN: [string, string, string, number, number][] = [
  ['Jay Chopra', 'HackAI Toronto @ StanHQ', '2026-12-04T20:05:00-05:00', 7, 1],
  ['Ricky Patel', 'HackAI Toronto @ StanHQ', '2026-12-04T20:41:00-05:00', 2, 1],
  ['Lucas Vu', 'HackAI Toronto @ StanHQ', '2026-12-04T21:30:00-05:00', 14, 2],
  ['Omid Torabi', 'HackAI Toronto @ StanHQ', '2026-12-05T10:15:00-05:00', 35, 2],
  ['Jay Chopra', 'HackAI Toronto @ StanHQ', '2026-12-05T12:30:00-05:00', 4, 1],
  ['Jason Cameron', 'HackAI Toronto @ StanHQ', '2026-12-05T13:05:00-05:00', 1.5, 1],
  ['Ricky Patel', 'HackAI Toronto @ StanHQ', '2026-12-05T14:10:00-05:00', 9, 1],
  ['Neerav Makwana', 'Grok Bot Hackathon Toronto - November', '2026-11-30T18:10:00-05:00', 6, 1],
  ['Kaleab Reta', 'CSCU Resume Roast', '2026-11-05T18:40:00-05:00', 2, 1],
  ['Lucas Vu', 'SOON Hackathon Fall 2026', '2026-10-24T21:20:00-04:00', 5, 1],
  ['Ethan Chac', 'CTRL+HACK+DEL 2.0', '2026-02-13T22:30:00-05:00', 95, 3],
  ['Aathithya Ananth', 'SolutionHacks', '2025-06-27T22:00:00-04:00', 120, 4],
  ['Benjamin deCosta', 'GenAI Genesis 2025', '2025-03-21T21:40:00-04:00', 50, 2],
];

const optins = new Set<string>([me.id]);
let n = 0;
for (const [who, evName, at, minutes, count] of PLAN) {
  const first = new Date(at);
  if (+first + minutes * 60_000 > Date.now()) { console.log(`skip (in the future): ${who} at ${evName}`); continue; }
  // The event Jacob is recorded at, and the person recorded at that same event (not a session's own "You added this event").
  const [ev] = await db`select ev.id, ev.place_id, ev.lat, ev.lng from events ev join edges me_e on me_e.dst_id = ev.id and me_e.src_id = ${me.id} and not me_e.hidden
    where ev.name = ${evName} and ev.merged_into is null limit 1`;
  if (!ev) { console.log(`skip: Jacob is not recorded at ${evName}`); continue; }
  const [p] = await db`select p.id, e.kind, e.evidence from people p join edges e on e.src_id = p.id and e.dst_id = ${ev.id} and e.kind in ('attended', 'hosted') and not e.hidden
    where p.name = ${who} and not p.hidden and p.id <> ${me.id} and e.evidence <> 'You added this event' order by (e.kind = 'hosted') desc limit 1`;
  if (!p) { console.log(`skip: ${who} is not recorded at ${evName}`); continue; }
  const [a, b] = [me.id as string, p.id as string].sort();
  const jitter = () => (Math.random() - 0.5) * 0.0003;
  const last = new Date(+first + minutes * 60_000);
  await db`insert into streetpass_encounters (a_person, b_person, event_id, place_id, lat, lng, first_at, last_at, seconds, count, demo, day)
    values (${a}, ${b}, ${ev.id}, ${ev.place_id}, ${ev.lat == null ? null : ev.lat + jitter()}, ${ev.lng == null ? null : ev.lng + jitter()}, ${first}, ${last},
      ${Math.round(minutes * 60)}, ${count}, true, (${first}::timestamptz at time zone 'America/Toronto')::date)
    on conflict (a_person, b_person, (coalesce(event_id, '00000000-0000-0000-0000-000000000000'::uuid)), day) where demo do update set
      first_at = excluded.first_at, last_at = excluded.last_at, seconds = excluded.seconds, count = excluded.count, demo = true`;
  optins.add(p.id);
  n++;
  console.log(`${who} at ${evName} (${p.kind}: ${String(p.evidence).slice(0, 50)}): ${minutes} min x${count}`);
}
// Sample opt-ins (visitor 'demo:<person id>'); a visitor's real opt-in row is never touched.
for (const id of optins) await db`insert into streetpass_optin (visitor, person_id, enabled, since, demo) values (${'demo:' + id}, ${id}, true, now(), true) on conflict (visitor) do nothing`;
forgetGraphs();
console.log(`seeded ${n} sample encounters, ${optins.size} sample opt-ins`);
await db.end();
