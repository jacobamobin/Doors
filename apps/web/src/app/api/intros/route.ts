import { answerIntro, createIntro, getIntro, type NodeRef } from '@rooms/core';
import { bad, checkSession, UUID } from '../_guard';

export const dynamic = 'force-dynamic';

/** POST { sessionId, bridgeId, aboutId?, target: {kind,id}, blurb? } -> { token, path: '/intro/<token>', payload: IntroPayload } */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; bridgeId?: string; aboutId?: string | null; target?: NodeRef; blurb?: string } | null;
  if (!b || typeof b.bridgeId !== 'string' || !UUID.test(b.bridgeId) || !b.target || typeof b.target.id !== 'string' || !['person', 'event', 'place'].includes(b.target.kind)) return bad('sessionId, bridgeId and target required');
  if (b.blurb !== undefined && (typeof b.blurb !== 'string' || b.blurb.length > 600)) return bad('blurb must be text of at most 600 characters');
  if (b.aboutId != null && (typeof b.aboutId !== 'string' || !UUID.test(b.aboutId))) return bad('Bad aboutId');
  const err = await checkSession(b.sessionId);
  if (err) return err;
  const r = await createIntro({ sessionId: b.sessionId!, bridgeId: b.bridgeId, aboutId: b.aboutId, target: b.target, blurb: b.blurb }).catch(() => null);
  return r ? Response.json(r) : bad('Unknown person or target', 404);
}

/** GET ?token= -> { status: 'open'|'yes'|'no', payload: IntroPayload }. 404 for an unknown token. */
export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get('token') ?? '';
  if (token.length > 100) return bad('unknown', 404);
  const r = await getIntro(token).catch(() => null);
  return r ? Response.json({ status: r.status, payload: r.payload }) : Response.json({ error: 'unknown' }, { status: 404 });
}

/** PATCH { token, status: 'yes'|'no' } -> { ok, status, confirmed }. A second answer returns 409 with the stored status. */
export async function PATCH(req: Request) {
  const b = (await req.json().catch(() => null)) as { token?: string; status?: string } | null;
  if (!b?.token || (b.status !== 'yes' && b.status !== 'no')) return Response.json({ error: 'token and status required' }, { status: 400 });
  if (b.token.length > 100) return bad('unknown', 404);
  const r = await answerIntro(b.token, b.status).catch(() => ({ ok: false, status: 'unknown' as const }));
  return Response.json(r, { status: r.ok ? 200 : r.status === 'unknown' ? 404 : 409 });
}
