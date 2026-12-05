// Usage: tsx scripts/devpost-counts.mts   Stores the public "Participants (N)" count of each Devpost hackathon that matters (the Stan ones, Jacob's graph,
// Hack the Valley X, UofTHacks 13, LarpHacks). The participants list itself needs a Devpost sign-in and is never read. At most 3 requests in flight.
import { sql } from '../packages/core/src/index';
const db = sql();
const rows = await db`select distinct e.id, e.name, e.url from events e where e.merged_into is null and e.url like '%.devpost.com%' and (
    e.id in (select i.node_id from session_items i join sessions s on s.id = i.session_id join people p on p.id = s.person_id where i.kind = 'event' and lower(p.devpost) = 'jacobamobin')
    or e.url ~ '(soon-hackathon|hackai|hack-the-valley|uofthacks|larphacks)')`;
console.log('hackathons to read:', rows.length);
let next = 0; const out: string[] = [];
await Promise.all(Array.from({ length: 3 }, async () => {
  while (next < rows.length) {
    const r = rows[next++];
    const html = await fetch(r.url, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/124.0 Safari/537.36' } }).then((x) => (x.ok ? x.text() : '')).catch(() => '');
    const m = html.replace(/<[^>]+>/g, ' ').match(/Participants\s*\((\d[\d,]*)\)/);
    if (m) { await db`update events set attendee_count = ${Number(m[1].replace(/,/g, ''))} where id = ${r.id}`; out.push(`${r.name}: ${m[1]}`); }
    else out.push(`${r.name}: no public count`);
    await new Promise((x) => setTimeout(x, 400));
  }
}));
console.log(out.join('\n'));
await db.end();
