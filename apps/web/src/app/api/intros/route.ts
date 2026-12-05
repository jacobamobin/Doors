import { answerIntro, createIntro, getIntro, type NodeRef } from '@rooms/core';

export const dynamic = 'force-dynamic';

/** POST { sessionId, bridgeId, aboutId?, target: {kind,id}, blurb? } -> { token, path: '/intro/<token>', payload: IntroPayload } */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; bridgeId?: string; aboutId?: string | null; target?: NodeRef; blurb?: string } | null;
  if (!b?.sessionId || !b.bridgeId || !b.target) return Response.json({ error: 'sessionId, bridgeId and target required' }, { status: 400 });
  const r = await createIntro({ sessionId: b.sessionId, bridgeId: b.bridgeId, aboutId: b.aboutId, target: b.target, blurb: b.blurb });
  return r ? Response.json(r) : Response.json({ error: 'unknown session, person or target' }, { status: 404 });
}

/** GET ?token= -> { status: 'open'|'yes'|'no', payload: IntroPayload }. 404 for an unknown token. */
export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get('token') ?? '';
  const r = await getIntro(token);
  return r ? Response.json({ status: r.status, payload: r.payload }) : Response.json({ error: 'unknown' }, { status: 404 });
}

/** PATCH { token, status: 'yes'|'no' } -> { ok, status, confirmed }. A second answer returns 409 with the stored status. */
export async function PATCH(req: Request) {
  const b = (await req.json().catch(() => null)) as { token?: string; status?: string } | null;
  if (!b?.token || (b.status !== 'yes' && b.status !== 'no')) return Response.json({ error: 'token and status required' }, { status: 400 });
  const r = await answerIntro(b.token, b.status);
  return Response.json(r, { status: r.ok ? 200 : r.status === 'unknown' ? 404 : 409 });
}
