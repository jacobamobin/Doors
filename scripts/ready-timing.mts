// Usage: tsx scripts/ready-timing.mts   Test session at StanHQ: seconds from pick to ready, whether the here-now event is in before ready, and any ready flapping.
process.env.DB_INFLIGHT ??= "8"; process.env.DB_POOL ??= "8"; // this script measures the real path, not a background citizen
import { computeDoor, loadGraph, createSession, getCandidates, pickCandidate, sessionStatus, sql } from '../packages/core/src/index';
const db = sql();
const [ev] = await db`select id, name, lat, lng from events where url like '%hackaistan%' and merged_into is null limit 1`;
// REAL=1 runs the exact code path of a real session (presence edge written, test = false) and flags it test afterwards so it never counts.
const real = process.env.REAL === '1';
const sid = await createSession('Jacob Mobin', ev.lat, ev.lng, !real);
let c: Awaited<ReturnType<typeof getCandidates>>;
for (let i = 0; i < 90; i++) { c = await getCandidates(sid); if (c?.status === 'ready') break; await new Promise((r) => setTimeout(r, 500)); }
const cand = c!.candidates.find((x) => x.devpost === 'jacobamobin') ?? c!.candidates[0];
const t0 = Date.now(); await pickCandidate(sid, cand.id);
const doors = async () => { const g = await loadGraph(sid, { fresh: true }); return ['Hack the Valley X', 'UofTHacks 13'].map((n) => { const e = Object.values(g.events).find((x) => x.name === n); if (!e) return `${n}: missing`; const d = computeDoor(g, { kind: 'event', id: e.id }); return `${n} known ${d.known.length} oneHop ${d.oneHop.length} outside ${d.outside.length}`; }).join('; '); };
let seenReady = 0, flaps = 0, evAtReady: boolean | null = null, last = false, tReady = 0;
for (;;) {
  const st = await sessionStatus(sid);
  if (st.ready && !last) { if (!tReady) { tReady = Date.now() - t0; const [r] = await db`select count(*)::int n from session_items where session_id = ${sid} and kind='event' and node_id = ${ev.id}`; evAtReady = r.n > 0;   console.log(`ready at ${(tReady / 1000).toFixed(1)}s people ${st.peopleFound} events ${st.eventsFound} hackaiEventIn=${evAtReady}`); console.log('  doors at ready:', await doors()); } seenReady++; }
  if (!st.ready && last) flaps++;
  last = st.ready;
  if (st.settled) { console.log('  doors at settled:', await doors());
  console.log(`settled at ${((Date.now() - t0) / 1000).toFixed(1)}s flaps=${flaps}`); break; }
  if (Date.now() - t0 > 120_000) { console.log('timeout', st); break; }
  await new Promise((r) => setTimeout(r, 250));
}
const slow = await db`select kind, sj.depth, extract(epoch from finished_at - locked_at)::numeric(6,1) s from jobs j join session_jobs sj on sj.job_id = j.id where sj.session_id = ${sid} order by s desc nulls last limit 6`;
console.log(slow.map((r) => `${r.kind}/d${r.depth}:${r.s}`).join(' '));
if (real) await db`update sessions set test = true where id = ${sid}`;
await db.end();
