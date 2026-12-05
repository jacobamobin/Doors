import { companyById, companyDoor, NICHES, nicheFor, nicheSearch, draftMessage, draftFacts, inGraph, loadGraph, momentsBetween, pickChannel, type Channel, type CompanyTier, type Draft, type DraftArgs, type NodeRef, type Person } from '@rooms/core';
import { allow, bad, checkSession, UUID } from '../_guard';

export const dynamic = 'force-dynamic';
const CHANNELS = ['imessage', 'instagram', 'x', 'gmail'];

/**
 * POST { sessionId, toId, aboutId?, target: {kind,id}, mode?: 'in'|'hired', channel? }
 *   -> { channel, subject: string|null, body, blurb, source: 'code'|'model'|'template', label: 'Draft — not sent' }
 * With `Accept: text/event-stream` the reply streams instead: `event: partial` frames carry the growing
 * draft ({channel, subject, body, blurb}, cumulative, email only) and one `event: draft` frame carries the
 * final draft (same JSON as above; it may differ from the last partial when the model broke a rule and
 * the code template was used). Chat channels are built in code and arrive as a single `draft` frame.
 * target.kind 'company' (mode 'hired'): `toId` is someone who works at the company (known or outside) or, with `aboutId` = a person who works there, the bridge to ask for an intro. The tone follows the tie: teammate, acquaintance, one hop, outside.
 * `toId` is the person who receives the message (the bridge); `aboutId` the person to be introduced to.
 * 400 for a bad body or channel, 404 for an unknown session or ids not in its graph, 429 when called too often.
 */
export async function POST(req: Request) {
  const stream = (req.headers.get('accept') ?? '').includes('text/event-stream');
  const b = (await req.json().catch(() => null)) as { sessionId?: string; toId?: string; aboutId?: string; target?: NodeRef; mode?: 'in' | 'hired'; channel?: Channel } | null;
  const t = b?.target;
  if (!b || typeof b.toId !== 'string' || !UUID.test(b.toId) || !t || typeof t.id !== 'string' || !['person', 'event', 'place', 'company', 'niche'].includes(t.kind)) return bad('sessionId, toId and target required');
  if (b.channel !== undefined && !CHANNELS.includes(b.channel)) return bad('Unknown channel');
  if (b.aboutId !== undefined && b.aboutId !== null && (typeof b.aboutId !== 'string' || !UUID.test(b.aboutId))) return bad('Bad aboutId');
  const err = await checkSession(b.sessionId);
  if (err) return err;
  // A draft is written from facts that rarely change: a graph up to a minute old is fine (refreshed in the background).
  const g = await loadGraph(b.sessionId!, { maxAgeMs: 60_000 }).catch(() => null);
  if (!g) return bad('Temporarily unavailable', 503);
  const me = g.people[g.meId];
  if (t.kind === 'company' || t.kind === 'niche') return companyDraft(b as never, g, me, t.id, t.kind, stream);
  const to = g.people[b.toId];
  if (!me || !to || !inGraph(g, t)) return bad('Unknown person or target', 404);
  // An intro asks the bridge about someone else: never fall back to a catch-up with the same person.
  if (b.aboutId && b.aboutId === b.toId) return bad('aboutId must differ from toId');
  if (!allow(`draft:${b.sessionId}`)) return bad('Slow down a little', 429);
  // A person door: the recipient is the via person, the target person is who to be introduced to.
  const about = b.aboutId ? g.people[b.aboutId] ?? null : t.kind === 'person' && t.id !== b.toId ? g.people[t.id] ?? null : null;
  const targetName = t.kind === 'person' ? g.people[t.id]?.name : t.kind === 'event' ? g.events[t.id]?.name : g.places[t.id]?.name;
  const channel = b.channel ?? pickChannel(to, b.mode === 'hired' ? 'hired' : 'in');
  const evidence = g.edges.filter((e) => (e.src.id === b.toId || e.dst.id === b.toId)).slice(0, 5).map((e) => e.evidence);
  return reply({ me, to, about, target: t, targetName: targetName ?? 'them', evidence, channel, moments: momentsBetween(g, g.meId, b.toId), facts: draftFacts(g, g.meId, b.toId, about ? about.id : null) }, {}, stream);
}

/** Writes the draft as JSON, or as server-sent events when the client asked for a stream. */
async function reply(args: DraftArgs, extra: Record<string, unknown>, stream: boolean): Promise<Response> {
  if (!stream) {
    try {
      return Response.json({ ...(await draftMessage(args)), ...extra, label: 'Draft — not sent' });
    } catch (e) {
      console.error('draft failed', String(e));
      return bad('Could not write a draft right now', 502);
    }
  }
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(ctl) {
      const send = (event: string, data: unknown) => { try { ctl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { /* client went away */ } };
      try {
        const d = await draftMessage(args, undefined, (p: Draft) => send('partial', p));
        send('draft', { ...d, ...extra, label: 'Draft — not sent' });
      } catch (e) {
        console.error('draft failed', String(e));
        send('error', { error: 'Could not write a draft right now' });
      }
      try { ctl.close(); } catch { /* closed */ }
    },
  });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' } });
}

type Body = { sessionId: string; toId: string; aboutId?: string; channel?: Channel };
/** The company door a draft is written from, kept a minute per session (the card that offers the draft just loaded it). */
const doors = new Map<string, { at: number; p: Promise<Awaited<ReturnType<typeof companyDoor>>> }>();
function doorFor(sessionId: string, companyId: string) {
  const k = `${sessionId}|${companyId}`, hit = doors.get(k);
  if (hit && Date.now() - hit.at < 60_000) return hit.p;
  const p = companyDoor(sessionId, companyId).catch(() => null);
  doors.set(k, { at: Date.now(), p });
  if (doors.size > 300) doors.delete(doors.keys().next().value!);
  return p;
}
async function companyDraft(b: Body, g: Awaited<ReturnType<typeof loadGraph>>, me: Person | undefined, companyId: string, kind: 'company' | 'niche', stream: boolean) {
  // A niche door has the same rows and tiers as a company door; its "company" is the topic label.
  const niche = kind === 'niche' ? NICHES.find((n) => n.key === companyId) ?? nicheFor(companyId.replace(/-/g, ' ')) : null;
  const [co, door] = await Promise.all([
    kind === 'niche' ? (niche ? { name: niche.label } : null) : companyById(companyId),
    kind === 'niche' ? (niche ? nicheSearch(b.sessionId, niche).then((x) => x?.door ?? null, () => null) : null) : doorFor(b.sessionId, companyId),
  ]);
  if (!me || !co || !door) return bad('Unknown person or target', 404);
  const all = [...door.known.map((r) => ({ r, k: 'known' as const })), ...door.oneHop.map((r) => ({ r, k: 'oneHop' as const })), ...door.outside.map((r) => ({ r, k: 'outside' as const }))];
  // The recipient either works at the company (known or outside), or is the bridge named by a one-hop row.
  const direct = all.find((x) => x.r.personId === b.toId && !b.aboutId);
  const hop = b.aboutId ? door.oneHop.find((r) => r.personId === b.aboutId && r.via === b.toId) : undefined;
  if (!direct && !hop) return bad('That person is not linked to this company', 404);
  if (!allow(`draft:${b.sessionId}`)) return bad('Slow down a little', 429);
  const to = hop ? g.people[b.toId] : direct!.r.person;
  const about = hop ? hop.person : null;
  if (!to) return bad('Unknown person or target', 404);
  let facts: ReturnType<typeof draftFacts>;
  // Someone outside the graph shares nothing with the sender, but the blurb still describes the sender (draftFacts with no recipient).
  try { facts = draftFacts(g, g.meId, g.people[to.id] ? to.id : '', about && g.people[about.id] ? about.id : null); }
  catch { facts = { meTo: { projects: [], events: [] }, toAbout: { projects: [], events: [] }, meAbout: { projects: [], events: [] } }; }
  const tier: CompanyTier = hop ? 'oneHop' : direct!.k === 'known' ? (facts.meTo.projects.length ? 'teammate' : 'acquaintance') : 'outside';
  const stated = (hop ?? direct!.r).evidence.at(-1)?.text ?? '';
  const said = stated.replace(/^Headline:\s*/i, '');
  const fact = tier === 'outside' && stated
    ? kind === 'niche' ? `I saw that you built ${stated}`
      : /^Works at\b/i.test(stated) ? `I saw on your public profile that you work at ${co.name}`
      : /^Headline:/i.test(stated) ? `I saw that your public headline reads "${said}"`
      : `I saw on your public profile that you are ${/^[aeiou]/i.test(stated) ? 'an' : 'a'} ${stated}`
    : null;
  const evidence = (hop ?? direct!.r).evidence.map((e) => e.text).slice(0, 5);
  return reply({ me, to, about, target: { kind, id: companyId }, targetName: co.name, evidence, channel: b.channel ?? pickChannel(to, 'hired'), facts, company: { tier, fact } }, { tier }, stream);
}
