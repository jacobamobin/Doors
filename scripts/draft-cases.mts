// Usage: tsx scripts/draft-cases.mts   Builds a test session for Jacob Mobin, then prints all four channels for a one-hop draft (Aathithya -> Isabella, Hack the Valley X) and a direct one (Aathithya).
import { startSessionForDevpost, sessionStatus, loadGraph, draftMessage, draftFacts, momentsBetween, findPersonLoose, sql, type Channel } from '../packages/core/src/index';
const sid = await startSessionForDevpost('Jacob Mobin', 'jacobamobin', true);
for (let i = 0; i < 200; i++) { if ((await sessionStatus(sid)).settled) break; await new Promise((r) => setTimeout(r, 500)); }
const g = await loadGraph(sid, { fresh: true });
const me = g.people[g.meId], to = findPersonLoose(g, 'Aathithya'), about = findPersonLoose(g, 'Isabella Zhong');
const ev = Object.values(g.events).find((e) => /hack the valley x/i.test(e.name));
if (!to || !about || !ev) throw new Error(`missing ${!!to} ${!!about} ${!!ev}`);
for (const [label, ab, tName] of [['ONE-HOP (to Aathithya, about Isabella, door HtV X)', about, ev.name], ['DIRECT from the door (to Aathithya, door HtV X)', null, ev.name]] as const) for (const channel of ['imessage', 'instagram', 'x', 'gmail'] as Channel[]) {
  const d = await draftMessage({ me, to, about: ab, target: { kind: 'event', id: ev.id }, targetName: tName, evidence: g.edges.filter((e) => e.src.id === to.id || e.dst.id === to.id).slice(0, 5).map((e) => e.evidence), channel, moments: momentsBetween(g, g.meId, to.id), facts: draftFacts(g, g.meId, to.id, ab?.id ?? null) });
  console.log(`\n== ${label} / ${channel}${d.subject ? '  subject: ' + d.subject : ''}\n${d.body}\n-- blurb: ${d.blurb}`);
}
// Person door: "How do I get introduced to David Vu?" -> recipient is the via person, target is David Vu, no door.
const david = findPersonLoose(g, 'David Vu');
if (david) for (const channel of ['imessage', 'gmail'] as Channel[]) {
  const d = await draftMessage({ me, to, about: david, target: { kind: 'person', id: david.id }, targetName: david.name, evidence: [], channel, moments: momentsBetween(g, g.meId, to.id), facts: draftFacts(g, g.meId, to.id, david.id) });
  console.log(`\n== PERSON DOOR (to Aathithya, about David Vu) / ${channel}${d.subject ? '  subject: ' + d.subject : ''}\n${d.body}\n-- blurb: ${d.blurb}`);
}
await sql().end();
