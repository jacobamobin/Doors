// Usage: tsx scripts/doors.mts <sessionId>   Lists every door in a session's graph with its tier sizes (known / one hop / outside).
import { loadGraph, computeDoor, sql } from '../packages/core/src/index';
const g = await loadGraph(process.argv[2], { fresh: true });
const rows: { kind: string; name: string; id: string; k: number; o: number; x: number }[] = [];
const add = (kind: 'person' | 'event' | 'place', id: string, name: string) => { const d = computeDoor(g, { kind, id }); rows.push({ kind, name, id, k: d.known.length, o: d.oneHop.length, x: d.outside.length }); };
for (const p of Object.values(g.places)) add('place', p.id, p.name);
for (const e of Object.values(g.events)) add('event', e.id, e.name);
for (const p of Object.values(g.people)) if (p.id !== g.meId) add('person', p.id, p.name);
const all3 = rows.filter((r) => r.k && r.o && r.x);
console.log('doors with all three tiers:', all3.length);
for (const r of all3.slice(0, 15)) console.log(r.kind, r.name, r.id, `known ${r.k} oneHop ${r.o} outside ${r.x}`);
console.log('--- best by tiers (places and events)');
for (const r of rows.filter((r) => r.kind !== 'person').sort((a, b) => (b.k ? 1 : 0) + (b.o ? 1 : 0) + (b.x ? 1 : 0) - ((a.k ? 1 : 0) + (a.o ? 1 : 0) + (a.x ? 1 : 0)) || b.k + b.o + b.x - (a.k + a.o + a.x)).slice(0, 12)) console.log(r.kind, r.name, `known ${r.k} oneHop ${r.o} outside ${r.x}`);
console.log('people with oneHop+known:', rows.filter((r) => r.kind === 'person' && r.k && r.o).length, 'with outside:', rows.filter((r) => r.kind === 'person' && r.x).length);
await sql().end();
