// Usage: tsx scripts/timing.mts [name=Jacob Mobin] [devpost=jacobamobin]   New session, then seconds from pick to first 20 people and to drained.
import { createSession, getCandidates, pickCandidate, sessionStatus, sql } from '../packages/core/src/index';
const name = process.argv[2] ?? 'Jacob Mobin', devpost = process.argv[3] ?? 'jacobamobin';
const sid = await createSession(name, null, null);
let c: Awaited<ReturnType<typeof getCandidates>>;
for (let i = 0; i < 90; i++) { c = await getCandidates(sid); if (c?.status === 'ready') break; await new Promise((r) => setTimeout(r, 500)); }
const cand = c!.status === 'ready' ? (c!.candidates.find((x) => x.devpost === devpost) ?? c!.candidates[0]) : undefined;
if (!cand) throw new Error('no candidate');
const t0 = Date.now(); await pickCandidate(sid, cand.id);
const db = sql(); let t20 = 0, quiet = 0;
let lastKey = '', lastChange = Date.now();
for (;;) {
  const [n] = await db`select count(*)::int c from session_items where session_id = ${sid} and kind = 'person'`;
  if (!t20 && n.c >= 20) { t20 = Date.now() - t0; console.log(`first 20 people at ${(t20 / 1000).toFixed(1)}s`); }
  const st = await sessionStatus(sid);
  const key = `${n.c}|${st.done}|${st.pending}|${st.running}`;
  if (key !== lastKey) { lastKey = key; lastChange = Date.now(); }
  const idle = st.pending === 0 && st.running === 0 && Date.now() - lastChange > 10_000;
  if (idle) { console.log(`drained at ${((lastChange - t0) / 1000).toFixed(1)}s, people ${n.c}`, st); break; }
  if (Date.now() - t0 > 240_000) { console.log('timeout', st); break; }
  await new Promise((r) => setTimeout(r, 500));
}
const slow = await db`select kind, count(*)::int n, round(avg(extract(epoch from finished_at - locked_at))::numeric,1) avg_s from jobs j join session_jobs sj on sj.job_id = j.id where sj.session_id = ${sid} group by kind order by n desc`;
console.log(slow);
await db.end();
