import { companyById, companyDoor, NICHES, nicheFor, nicheSearch, findCompany, groundedDraft, inGraph, loadGraph, pickChannel, sharedHistory, type Channel, type CompanyTier, type DraftAsk, type NodeRef, type Person, type ResearchInput } from '@rooms/core';
import { allow, bad, checkSession, UUID } from '../_guard';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const CHANNELS = ['imessage', 'linkedin', 'instagram', 'x', 'gmail'];
const ASK_KINDS = ['job', 'intro', 'team', 'meet', 'catchup', 'question'];

/**
 * POST { sessionId, toId, aboutId?, target: {kind,id}, mode?: 'in'|'hired', channel?, ask?: {kind, topic, event?} }
 *   -> { channel, subject: string|null, body, blurb, source: 'model'|'template', label: 'Draft — not sent' }
 * Every draft is grounded: the server first reads who the recipient is (their own pages and stated roles), the topic and their tie to
 * it, and the real shared history (event tense against today, direct mutual people, projects); then one model call writes from those
 * facts only, and code checks it (topic named, no name outside the facts, event tense, no claimed opening). One rewrite on a failed
 * check, then a plain code draft from the same facts. A few seconds; correctness over speed.
 * With `Accept: text/event-stream` the reply is one `event: draft` frame (same JSON) or `event: error`.
 * `ask` is what the user asked for (from the chat); without it: an intro when there is an aboutId, roles at a company for a company door,
 * a question about an event or place target, else a catch-up (or a first hello when the two share nothing).
 * target.kind 'company' (mode 'hired'): `toId` is someone who works at the company (known or outside) or, with `aboutId` = a person who
 * works there, the bridge to ask for an intro.
 * 400 for a bad body or channel, 404 for an unknown session or ids not in its graph, 429 when called too often.
 */
export async function POST(req: Request) {
  const stream = (req.headers.get('accept') ?? '').includes('text/event-stream');
  const b = (await req.json().catch(() => null)) as { sessionId?: string; toId?: string; aboutId?: string; target?: NodeRef; mode?: 'in' | 'hired'; channel?: Channel; ask?: DraftAsk } | null;
  const t = b?.target;
  if (!b || typeof b.toId !== 'string' || !UUID.test(b.toId) || !t || typeof t.id !== 'string' || !['person', 'event', 'place', 'company', 'niche'].includes(t.kind)) return bad('sessionId, toId and target required');
  if (b.channel !== undefined && !CHANNELS.includes(b.channel)) return bad('Unknown channel');
  if (b.aboutId !== undefined && b.aboutId !== null && (typeof b.aboutId !== 'string' || !UUID.test(b.aboutId))) return bad('Bad aboutId');
  const askIn = b.ask && typeof b.ask === 'object' && ASK_KINDS.includes(b.ask.kind) ? { kind: b.ask.kind, topic: typeof b.ask.topic === 'string' ? b.ask.topic.slice(0, 120) : null, event: typeof b.ask.event === 'string' ? b.ask.event.slice(0, 160) : null } as DraftAsk : null;
  const err = await checkSession(b.sessionId);
  if (err) return err;
  // A draft is written from facts that rarely change: a graph up to a minute old is fine (refreshed in the background).
  const g = await loadGraph(b.sessionId!, { maxAgeMs: 60_000 }).catch(() => null);
  if (!g) return bad('Temporarily unavailable', 503);
  const me = g.people[g.meId];
  if (t.kind === 'company' || t.kind === 'niche') return companyDraft(b as never, g, me, t.id, t.kind, askIn, stream);
  const to = g.people[b.toId];
  if (!me || !to || !inGraph(g, t)) return bad('Unknown person or target', 404);
  // An intro asks the bridge about someone else: never fall back to a catch-up with the same person.
  if (b.aboutId && b.aboutId === b.toId) return bad('aboutId must differ from toId');
  if (!allow(`draft:${b.sessionId}`)) return bad('Slow down a little', 429);
  // A person door: the recipient is the via person, the target person is who to be introduced to.
  const about = b.aboutId ? g.people[b.aboutId] ?? null : t.kind === 'person' && t.id !== b.toId ? g.people[t.id] ?? null : null;
  const targetName = t.kind === 'event' ? g.events[t.id]?.name : t.kind === 'place' ? g.places[t.id]?.name : null;
  const h = sharedHistory(g, g.meId, to.id);
  const ask: DraftAsk = about ? { kind: 'intro', topic: about.name }
    : askIn ?? (targetName ? (b.mode === 'hired' ? { kind: 'job', topic: targetName } : { kind: 'question', topic: targetName })
      : h.events.length || h.projects.length || h.mutual.length ? { kind: 'catchup', topic: null } : { kind: 'meet', topic: null });
  const channel = b.channel ?? pickChannel(to, b.mode === 'hired' || ask.kind === 'job' ? 'hired' : 'in');
  const company = ask.topic && (ask.kind === 'job' || ask.kind === 'question') ? await findCompany(ask.topic).catch(() => null) : null;
  return reply({ g, to, about, ask, channel, company }, {}, stream);
}

/** Writes the draft as JSON, or as one server-sent `draft` event when the client asked for a stream. */
async function reply(input: ResearchInput, extra: Record<string, unknown>, stream: boolean): Promise<Response> {
  const run = async () => {
    const t0 = Date.now();
    const r = await groundedDraft(input);
    console.log(`draft ${r.draft.source} for ${input.ask.kind}${r.research.topic ? ` (${r.research.topic.name})` : ''}: ${r.attempts} attempt${r.attempts === 1 ? '' : 's'}, ${Date.now() - t0} ms${r.problems.some((p) => p.length) ? `, rejected: ${JSON.stringify(r.problems)}` : ''}`);
    return { ...r.draft, ...extra, label: 'Draft — not sent' };
  };
  if (!stream) {
    try { return Response.json(await run()); } catch (e) { console.error('draft failed', String(e)); return bad('Could not write a draft right now', 502); }
  }
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(ctl) {
      const send = (event: string, data: unknown) => { try { ctl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { /* client went away */ } };
      const beat = setInterval(() => { try { ctl.enqueue(enc.encode(': keep-alive\n\n')); } catch { /* closed */ } }, 5000);
      try { send('draft', await run()); } catch (e) { console.error('draft failed', String(e)); send('error', { error: 'Could not write a draft right now' }); }
      clearInterval(beat);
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
async function companyDraft(b: Body, g: Awaited<ReturnType<typeof loadGraph>>, me: Person | undefined, companyId: string, kind: 'company' | 'niche', askIn: DraftAsk | null, stream: boolean) {
  // A niche door has the same rows and tiers as a company door; its "company" is the topic label.
  const niche = kind === 'niche' ? NICHES.find((n) => n.key === companyId) ?? nicheFor(companyId.replace(/-/g, ' ')) : null;
  const [co, door] = await Promise.all([
    kind === 'niche' ? (niche ? { id: companyId, name: niche.label } : null) : companyById(companyId),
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
  const tier: CompanyTier = hop ? 'oneHop' : direct!.k === 'known' ? (sharedHistory(g, g.meId, to.id).projects.length ? 'teammate' : 'acquaintance') : 'outside';
  const ask: DraftAsk = kind === 'niche' ? { kind: 'question', topic: co.name } : askIn?.kind === 'job' || askIn?.kind === 'question' ? { ...askIn, topic: co.name } : { kind: 'job', topic: co.name };
  return reply({ g, to, about, ask, channel: b.channel ?? pickChannel(to, 'hired'), company: kind === 'company' ? { id: co.id, name: co.name } : null }, { tier }, stream);
}
