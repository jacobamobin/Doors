// Usage: tsx scripts/merge.mts   Soft-merges known stale duplicates (sets merged_into, deletes nothing) and nulls rough event locations. Re-runnable.
import { sql, mergeEvents, mergePlaces, setEventLocation, hidePlace, NON_VENUE_KINDS } from '../packages/core/src/index';
const db = sql();
const ev = async (url: string) => (await db`select id from events where url = ${url}`)[0]?.id as string | undefined;
const pl = async (ext: string) => (await db`select id from places where external_id = ${ext}`)[0]?.id as string | undefined;

const devpostHack = await ev('https://hackai-toronto.devpost.com/'), lumaHack = await ev('https://luma.com/hackaistan');
if (devpostHack && lumaHack) { await mergeEvents(devpostHack, lumaHack); console.log('merged Devpost HackAI event into Luma event'); }
const stan = await pl('company:stan');
if (stan) for (const ext of ['luma:ChIJsXqHNC_L1IkR5xPulSO1mmQ', 'osm:way/1228632684']) {
  const id = await pl(ext);
  if (id) { await mergePlaces(id, stan); console.log('merged place', ext, 'into Stan'); }
}
// Rough locations (city centroid, town, postal code) are not shown on the map.
for (const url of ['https://soon-hackathon-f26.devpost.com/', 'https://soon-hackathon.devpost.com/', 'https://goonhacks.devpost.com/']) {
  const id = await ev(url);
  if (id) { await setEventLocation(id, null, null, null); console.log('cleared rough location', url); }
}
// Places that are not somewhere a person goes (cities, villages, roads, postcodes, defibrillators, bus stops): soft-hidden.
const kinds = [...NON_VENUE_KINDS];
const junk = await db`select id, name, kind from places where kind = any(${kinds}) and not hidden and merged_into is null and external_id <> 'company:stan'`;
const inter = await db`select id, name, kind from places where name like '% / %' and not hidden`;
for (const j of [...junk, ...inter]) { await hidePlace(j.id); console.log('hid place', j.kind, j.name); }
await db.end();
