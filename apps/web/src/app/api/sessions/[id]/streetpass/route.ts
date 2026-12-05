import { forgetStreetPass, setStreetPass, streetPassState } from '@rooms/core';
import { allow, bad, checkSession, isDemo } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * StreetPass for this session's person (opt-in, off by default).
 * GET               -> { enabled, since, encounters: [{ personId, name, photoUrl, role, eventId, eventName, placeId, placeName, lat, lng,
 *                        firstAt, lastAt, minutes, count, strength: 'brief' | 'talked' | 'hung out', demo }] }   newest first; real passes only,
 *                        sample ones (demo: true) only with ?demo=1 and when there is no real one
 * POST { enabled }  -> { ok: true, enabled }   on needs location on (400 "Turn location on first"); off stops recording and drops pings
 * DELETE            -> { ok: true, deleted }   "Forget my passes": deletes every encounter and ping of this person, and turns it off
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  try {
    return Response.json(await streetPassState(id, isDemo(req)));
  } catch (e) {
    console.error('streetpass failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  const b = (await req.json().catch(() => null)) as { enabled?: unknown } | null;
  if (typeof b?.enabled !== 'boolean') return bad('enabled must be true or false');
  if (!allow('sp:' + id, 30)) return bad('Too many changes, try again in a minute', 429);
  try {
    const r = await setStreetPass(id, b.enabled);
    return 'error' in r ? bad(r.error) : Response.json(r);
  } catch (e) {
    console.error('streetpass toggle failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  try {
    const r = await forgetStreetPass(id);
    return 'error' in r ? bad(r.error) : Response.json(r);
  } catch (e) {
    console.error('streetpass forget failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
