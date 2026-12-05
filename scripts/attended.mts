// Usage: tsx scripts/attended.mts <devpost-username> <luma-url> [<luma-url> ...]
// Marks Luma events as registered for the person behind a Devpost username. Every new session for that person then reads those events
// through the normal luma_event job (hosts come in, the knows rules apply). Reuses the stored event row when there is one.
import { addEdge, classifyEventUrl, fetchPage, LUMA_GOING, parseLumaEvent, sql, upsertEvent, forgetGraphs } from '../packages/core/src/index';
const [username, ...urls] = process.argv.slice(2);
if (!username || !urls.length) throw new Error('usage: attended.mts <devpost-username> <url...>');
const db = sql();
const [person] = await db`select id, name from people where lower(devpost) = ${username.toLowerCase()} limit 1`;
if (!person) throw new Error(`no person with devpost ${username}`);
for (const raw of urls) {
  const spec = classifyEventUrl(raw);
  if (!spec || (spec.kind !== 'luma_event' && spec.kind !== 'devpost_hackathon')) { console.log('skip (not a Luma or Devpost event url):', raw); continue; }
  const sub = spec.kind === 'devpost_hackathon' ? String(spec.payload.subdomain) : null;
  const url = sub ? `https://${sub}.devpost.com` : String(spec.payload.url);
  let [ev] = await db`select id, name, url from events where merged_into is null and url = any(${sub ? [url, url + '/'] : [url]})`;
  if (!ev && sub) { console.log('no stored event for', url, '(run its devpost_hackathon job first)'); continue; }
  if (!ev) {
    const e = parseLumaEvent((await fetchPage(url)).html, url);
    const row = await upsertEvent({ name: e.name, kind: /hack/i.test(e.name) ? 'hackathon' : 'meetup', url: e.url, startsAt: e.startsAt, endsAt: e.endsAt, lat: e.lat, lng: e.lng, placeId: null });
    ev = { id: row.id, name: row.name };
  }
  await addEdge({ src: { kind: 'person', id: person.id }, dst: { kind: 'event', id: ev.id }, kind: 'attended', evidence: `${LUMA_GOING}: ${ev.name}`, sourceUrl: ev.url ?? url, confidence: 0.95 });
  // A same-url edge written by an earlier paste would block the insert above: upgrade its evidence.
  await db`update edges set evidence = ${`${LUMA_GOING}: ${ev.name}`} where src_id = ${person.id} and dst_id = ${ev.id} and kind = 'attended' and evidence = 'You added this event'`;
  console.log(`${person.name} -> ${ev.name} (${url})`);
}
forgetGraphs();
await db.end();
