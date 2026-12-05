process.env.DB_INFLIGHT ??= '8'; process.env.DB_POOL ??= '8';
import { createSession, getCandidates, pickCandidate, sessionStatus, sql } from '../packages/core/src/index';
const db = sql();
const [ev] = await db`select id, lat, lng from events where url like '%hackaistan%' and merged_into is null limit 1`;
const sid = await createSession('Jacob Mobin', ev.lat, ev.lng, true);
let c: any; for (let i = 0; i < 90; i++) { c = await getCandidates(sid); if (c?.status === 'ready') break; await new Promise((r) => setTimeout(r, 500)); }
const t0 = Date.now(); await pickCandidate(sid, (c.candidates.find((x: any) => x.devpost === 'jacobamobin') ?? c.candidates[0]).id);
for (let i = 0; i < 90; i++) {
  const st = await sessionStatus(sid);
  const open = await db`select j.kind, sj.depth, j.status, sj.delivering, left(j.dedupe_key, 40) k from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = ${sid} and sj.depth <= 1 and (j.status in ('pending','running') or sj.delivering)`;
  console.log(((Date.now() - t0) / 1000).toFixed(1), st.ready, st.status, open.map((o: any) => `${o.kind}/d${o.depth}/${o.status}${o.delivering ? '/D' : ''}`).join(' '));
  if (st.ready) break; await new Promise((r) => setTimeout(r, 1000));
}
process.exit(0);
