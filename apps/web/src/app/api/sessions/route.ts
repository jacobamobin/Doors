import { createSession, cleanName } from '@rooms/core';
import { bad } from '../_guard';

export const dynamic = 'force-dynamic';

/** POST { name, lat, lng, acceptedTerms } -> { sessionId } */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { name?: unknown; lat?: unknown; lng?: unknown; acceptedTerms?: unknown } | null;
  if (!b || b.acceptedTerms !== true) return bad('You must accept the terms.');
  if (typeof b.name !== 'string') return bad('Enter your name.');
  const name = cleanName(b.name);
  if ([...name].length < 2) return bad('Enter your name.');
  const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max ? v : null);
  try {
    // Test sessions (their presence is never shown to anyone else) need the server-side token.
    const test = (b as { test?: unknown }).test === true && !!process.env.TEST_TOKEN && req.headers.get('x-test-token') === process.env.TEST_TOKEN;
    const sessionId = await createSession(name, num(b.lat, 90), num(b.lng, 180), test);
    return Response.json({ sessionId });
  } catch (e) {
    console.error('create session failed', String(e));
    return bad('Could not start a session', 500);
  }
}
