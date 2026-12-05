// Usage: tsx scripts/testsession.mts [name] [devpost]   Starts a TEST session (never shown to anyone else), waits until settled, prints its id.
import { startSessionForDevpost, sessionStatus, sql } from '../packages/core/src/index';
const name = process.argv[2] ?? 'Jacob Mobin', devpost = process.argv[3] ?? 'jacobamobin';
const t0 = Date.now();
const id = await startSessionForDevpost(name, devpost, true);
let ready = 0;
for (;;) {
  const st = await sessionStatus(id);
  if (st.ready && !ready) { ready = Date.now() - t0; console.log(`ready at ${(ready / 1000).toFixed(1)}s, people ${st.peopleFound}`); }
  if (st.settled || Date.now() - t0 > 300_000) { console.log(`settled at ${((Date.now() - t0) / 1000).toFixed(1)}s`, st.peopleFound, st.eventsFound, st.dead); break; }
  await new Promise((r) => setTimeout(r, 1000));
}
console.log(id);
await sql().end();
