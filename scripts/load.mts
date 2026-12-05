// Usage: tsx scripts/load.mts [n=20]   Starts n sessions for distinct real Devpost usernames from the cache and checks they all finish.
import { sql, startSessionForDevpost } from '../packages/core/src/index';
const n = Number(process.argv[2] ?? 20);
const db = sql();
const rows = await db`select name, devpost from people where devpost is not null and hidden = false and confidence >= 0.8
  and devpost not in ('jacobamobin') order by random() limit ${n * 3}`;
const seen = new Set<string>(), pick: { name: string; devpost: string }[] = [];
for (const r of rows) { const d = (r.devpost as string).toLowerCase(); if (!seen.has(d) && pick.length < n) { seen.add(d); pick.push({ name: r.name, devpost: r.devpost }); } }
const t0 = Date.now();
const ids = await Promise.all(pick.map((p) => startSessionForDevpost(p.name, p.devpost)));
console.log(`started ${ids.length} sessions`);
const ready = new Map<string, number>();
while (Date.now() - t0 < 3 * 60_000 && ready.size < ids.length) {
  for (const id of ids) {
    if (ready.has(id)) continue;
    // ready = nothing left to do at depth 0-1 (the owner's own profile, teammates, hackathons); depth 2 is background enrichment
    const [o] = await db`select count(*)::int c from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = ${id} and sj.depth <= 1 and j.status in ('pending','running')`;
    if (o.c === 0) ready.set(id, Math.round((Date.now() - t0) / 1000));
  }
  await new Promise((r) => setTimeout(r, 3000));
}
const [bg] = await db`select count(*)::int c from session_jobs sj join jobs j on j.id = sj.job_id where sj.session_id = any(${ids}::uuid[]) and j.status in ('pending','running')`;
console.log(`background jobs still open: ${bg.c}`);
console.log(`ready ${ready.size}/${ids.length} within ${Math.round((Date.now() - t0) / 1000)}s; times`, [...ready.values()].sort((a, b) => a - b).join(','));
const [stuck] = await db`select count(*)::int c from jobs where status = 'running' and locked_at < now() - interval '3 minutes'`;
const [run] = await db`select count(*)::int c from jobs where status = 'running'`;
const [dup] = await db`select count(*)::int c from (select source_url from people where source_url is not null group by source_url, name having count(*) > 1) x`;
const [dupSrc] = await db`select count(*)::int c from (select url from sources group by url having count(*) > 1) x`;
const [dupEv] = await db`select count(*)::int c from (select url from events group by url having count(*) > 1) x`;
const [dead] = await db`select count(*)::int c from jobs where status = 'dead' and finished_at > now() - interval '10 minutes'`;
const [dupDev] = await db`select count(*)::int c from (select lower(devpost) from people where devpost is not null group by lower(devpost) having count(*) > 1) x`;
const [dupEdge] = await db`select count(*)::int c from (select src_id, dst_id, kind, source_url from edges group by 1,2,3,4 having count(*) > 1) x`;
console.log({ stuckRunningOver3min: stuck.c, runningNow: run.c, duplicateSourceUrls: dupSrc.c, duplicatePersonSameSource: dup.c, duplicateEventUrls: dupEv.c, duplicateDevpostPeople: dupDev.c, duplicateEdgesSameSource: dupEdge.c, recentDead: dead.c });
console.log(pick.map((p) => p.devpost).join(' '));
await db.end();
