import { draftMessage, draftFacts, inGraph, loadGraph, momentsBetween, pickChannel, type Channel, type NodeRef } from '@rooms/core';
import { allow, bad, checkSession, UUID } from '../_guard';

export const dynamic = 'force-dynamic';
const CHANNELS = ['imessage', 'instagram', 'x', 'gmail'];

/**
 * POST { sessionId, toId, aboutId?, target: {kind,id}, mode?: 'in'|'hired', channel? }
 *   -> { channel, subject: string|null, body, blurb, label: 'Draft — not sent' }
 * `toId` is the person who receives the message (the bridge); `aboutId` the person to be introduced to.
 * 400 for a bad body or channel, 404 for an unknown session or ids not in its graph, 429 when called too often.
 */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; toId?: string; aboutId?: string; target?: NodeRef; mode?: 'in' | 'hired'; channel?: Channel } | null;
  const t = b?.target;
  if (!b || typeof b.toId !== 'string' || !UUID.test(b.toId) || !t || typeof t.id !== 'string' || !['person', 'event', 'place'].includes(t.kind)) return bad('sessionId, toId and target required');
  if (b.channel !== undefined && !CHANNELS.includes(b.channel)) return bad('Unknown channel');
  if (b.aboutId !== undefined && b.aboutId !== null && (typeof b.aboutId !== 'string' || !UUID.test(b.aboutId))) return bad('Bad aboutId');
  const err = await checkSession(b.sessionId);
  if (err) return err;
  const g = await loadGraph(b.sessionId!).catch(() => null);
  if (!g) return bad('Temporarily unavailable', 503);
  const me = g.people[g.meId], to = g.people[b.toId];
  if (!me || !to || !inGraph(g, t)) return bad('Unknown person or target', 404);
  // An intro asks the bridge about someone else: never fall back to a catch-up with the same person.
  if (b.aboutId && b.aboutId === b.toId) return bad('aboutId must differ from toId');
  if (!allow(`draft:${b.sessionId}`)) return bad('Slow down a little', 429);
  // A person door: the recipient is the via person, the target person is who to be introduced to.
  const about = b.aboutId ? g.people[b.aboutId] ?? null : t.kind === 'person' && t.id !== b.toId ? g.people[t.id] ?? null : null;
  const targetName = t.kind === 'person' ? g.people[t.id]?.name : t.kind === 'event' ? g.events[t.id]?.name : g.places[t.id]?.name;
  const channel = b.channel ?? pickChannel(to, b.mode === 'hired' ? 'hired' : 'in');
  const evidence = g.edges.filter((e) => (e.src.id === b.toId || e.dst.id === b.toId)).slice(0, 5).map((e) => e.evidence);
  try {
    const d = await draftMessage({ me, to, about, target: t, targetName: targetName ?? 'them', evidence, channel, moments: momentsBetween(g, g.meId, b.toId), facts: draftFacts(g, g.meId, b.toId, about ? about.id : null) });
    return Response.json({ ...d, label: 'Draft — not sent' });
  } catch (e) {
    console.error('draft failed', String(e));
    return bad('Could not write a draft right now', 502);
  }
}
