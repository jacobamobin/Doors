import { companyById, companyDoor, NICHES, nicheFor, nicheSearch, draftMessage, draftFacts, inGraph, loadGraph, momentsBetween, pickChannel, type Channel, type CompanyTier, type NodeRef, type Person } from '@rooms/core';
import { allow, bad, checkSession, UUID } from '../_guard';

export const dynamic = 'force-dynamic';
const CHANNELS = ['imessage', 'instagram', 'x', 'gmail'];

/**
 * POST { sessionId, toId, aboutId?, target: {kind,id}, mode?: 'in'|'hired', channel? }
 *   -> { channel, subject: string|null, body, blurb, label: 'Draft — not sent' }
 * target.kind 'company' (mode 'hired'): `toId` is someone who works at the company (known or outside) or, with `aboutId` = a person who works there, the bridge to ask for an intro. The tone follows the tie: teammate, acquaintance, one hop, outside.
 * `toId` is the person who receives the message (the bridge); `aboutId` the person to be introduced to.
 * 400 for a bad body or channel, 404 for an unknown session or ids not in its graph, 429 when called too often.
 */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; toId?: string; aboutId?: string; target?: NodeRef; mode?: 'in' | 'hired'; channel?: Channel } | null;
  const t = b?.target;
  if (!b || typeof b.toId !== 'string' || !UUID.test(b.toId) || !t || typeof t.id !== 'string' || !['person', 'event', 'place', 'company', 'niche'].includes(t.kind)) return bad('sessionId, toId and target required');
  if (b.channel !== undefined && !CHANNELS.includes(b.channel)) return bad('Unknown channel');
  if (b.aboutId !== undefined && b.aboutId !== null && (typeof b.aboutId !== 'string' || !UUID.test(b.aboutId))) return bad('Bad aboutId');
  const err = await checkSession(b.sessionId);
  if (err) return err;
  const g = await loadGraph(b.sessionId!).catch(() => null);
  if (!g) return bad('Temporarily unavailable', 503);
  const me = g.people[g.meId];
  if (t.kind === 'company' || t.kind === 'niche') return companyDraft(b as never, g, me, t.id, t.kind);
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
  try {
    const d = await draftMessage({ me, to, about, target: t, targetName: targetName ?? 'them', evidence, channel, moments: momentsBetween(g, g.meId, b.toId), facts: draftFacts(g, g.meId, b.toId, about ? about.id : null) });
    return Response.json({ ...d, label: 'Draft — not sent' });
  } catch (e) {
    console.error('draft failed', String(e));
    return bad('Could not write a draft right now', 502);
  }
}

type Body = { sessionId: string; toId: string; aboutId?: string; channel?: Channel };
async function companyDraft(b: Body, g: Awaited<ReturnType<typeof loadGraph>>, me: Person | undefined, companyId: string, kind: 'company' | 'niche') {
  // A niche door has the same rows and tiers as a company door; its "company" is the topic label.
  const niche = kind === 'niche' ? NICHES.find((n) => n.key === companyId) ?? nicheFor(companyId.replace(/-/g, ' ')) : null;
  const co = kind === 'niche' ? (niche ? { name: niche.label } : null) : await companyById(companyId);
  const door = kind === 'niche' ? (niche ? (await nicheSearch(b.sessionId, niche).catch(() => null))?.door ?? null : null) : await companyDoor(b.sessionId, companyId).catch(() => null);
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
  try { facts = g.people[to.id] ? draftFacts(g, g.meId, to.id, about && g.people[about.id] ? about.id : null) : { meTo: { projects: [], events: [] }, toAbout: { projects: [], events: [] }, meAbout: { projects: [], events: [] } }; }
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
  try {
    const d = await draftMessage({ me, to, about, target: { kind, id: companyId }, targetName: co.name, evidence, channel: b.channel ?? pickChannel(to, 'hired'), facts, company: { tier, fact } });
    return Response.json({ ...d, tier, label: 'Draft — not sent' });
  } catch (e) {
    console.error('draft failed', String(e));
    return bad('Could not write a draft right now', 502);
  }
}
