// Usage: tsx scripts/doorrows.mts <sessionId> <name fragment>...   Prints the exact rows of each tier for matching events/places/people.
import { loadGraph, computeDoor, sql } from '../packages/core/src/index';
const g = await loadGraph(process.argv[2], { fresh: true });
const me = g.meId;
for (const frag of process.argv.slice(3)) {
  const t = [...Object.values(g.places).map((p) => ({ kind: 'place' as const, id: p.id, name: p.name })), ...Object.values(g.events).map((e) => ({ kind: 'event' as const, id: e.id, name: e.name })), ...Object.values(g.people).map((p) => ({ kind: 'person' as const, id: p.id, name: p.name }))].find((x) => x.name.toLowerCase().includes(frag.toLowerCase()));
  if (!t) { console.log('no match', frag); continue; }
  const attended = t.kind === 'event' && g.edges.some((e) => e.src.id === me && e.dst.id === t.id && e.kind === 'attended');
  const d = computeDoor(g, { kind: t.kind, id: t.id });
  console.log(`\n=== ${t.kind} ${t.name} (owner attended: ${attended})`);
  for (const [tier, rows] of [['KNOWN', d.known], ['ONE HOP', d.oneHop], ['OUTSIDE', d.outside]] as const) {
    console.log(`-- ${tier} (${rows.length})`);
    for (const r of rows.slice(0, 5)) console.log(`   ${g.people[r.personId].name}${g.people[r.personId].publicRole ? ` [${g.people[r.personId].publicRole}]` : ''}${r.via ? ` via ${g.people[r.via]?.name}` : ''} :: ${r.evidence.map((e) => `${e.text} <${e.sourceUrl}>`).join(' | ').slice(0, 300)}`);
  }
}
await sql().end();
