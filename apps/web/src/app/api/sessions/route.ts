import { createSession } from '@rooms/core';

export const dynamic = 'force-dynamic';

/** POST { name, lat, lng, acceptedTerms } -> { sessionId } */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { name?: unknown; lat?: unknown; lng?: unknown; acceptedTerms?: unknown } | null;
  if (!b || b.acceptedTerms !== true) return Response.json({ error: 'You must accept the terms.' }, { status: 400 });
  if (typeof b.name !== 'string' || b.name.trim().length < 2) return Response.json({ error: 'Enter your name.' }, { status: 400 });
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const sessionId = await createSession(b.name.slice(0, 120), num(b.lat), num(b.lng));
  return Response.json({ sessionId });
}
