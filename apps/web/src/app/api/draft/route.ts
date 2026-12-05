import { draftMessage, loadGraph, momentsBetween, pickChannel, type Channel, type NodeRef } from '@rooms/core';

export const dynamic = 'force-dynamic';

/**
 * POST { sessionId, toId, aboutId?, target: {kind,id}, mode?: 'in'|'hired', channel? }
 *   -> { channel, subject: string|null, body, blurb, label: 'Draft — not sent' }
 * `toId` is the person who receives the message (the bridge); `aboutId` the person to be introduced to.
 */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; toId?: string; aboutId?: string; target?: NodeRef; mode?: 'in' | 'hired'; channel?: Channel } | null;
  if (!b?.sessionId || !b.toId || !b.target) return Response.json({ error: 'sessionId, toId and target required' }, { status: 400 });
  const g = await loadGraph(b.sessionId).catch(() => null);
  const me = g?.people[g.meId], to = g?.people[b.toId];
  if (!g || !me || !to) return Response.json({ error: 'unknown session or person' }, { status: 404 });
  const about = b.aboutId ? g.people[b.aboutId] ?? null : null;
  const t = b.target;
  const targetName = t.kind === 'person' ? g.people[t.id]?.name : t.kind === 'event' ? g.events[t.id]?.name : g.places[t.id]?.name;
  const channel = b.channel ?? pickChannel(to, b.mode ?? 'in');
  const evidence = g.edges.filter((e) => (e.src.id === b.toId || e.dst.id === b.toId)).slice(0, 5).map((e) => e.evidence);
  try {
    const d = await draftMessage({ me, to, about, target: t, targetName: targetName ?? 'them', evidence, channel, moments: momentsBetween(g, g.meId, b.toId) });
    return Response.json({ ...d, label: 'Draft — not sent' });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 502 });
  }
}
