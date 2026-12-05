import { setSessionLocation } from '@rooms/core';
import { bad, checkSession, hasTestToken } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * POST { lat: number, lng: number } -> { ok: true, newPasses }   location is on: store it, check presence at a running event, and (StreetPass on) record a ping
 * POST { lat: null, lng: null }     -> { ok: true }   location is off: coordinates forgotten and "You're here now" removed for this person
 * (POST {} or { off: true } also means off). 400 for bad numbers, 404 for an unknown session.
 * Dev-only: with header x-rooms-test-token = $ROOMS_TEST_TOKEN (server env, at least 16 characters; unset = off), ?fakeLat=..&fakeLng=..
 * sets the position and test sessions may record StreetPass pings, so two browser sessions can be put at the same spot.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  const b = (await req.json().catch(() => null)) as { lat?: unknown; lng?: unknown; off?: unknown } | null;
  const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max ? v : null);
  // Dev-only fake position: ?fakeLat=&fakeLng= on this URL, honoured only with the x-rooms-test-token header (see hasTestToken).
  const test = hasTestToken(req);
  const q = new URL(req.url).searchParams;
  const fake = test && q.get('fakeLat') != null ? { lat: Number(q.get('fakeLat')), lng: Number(q.get('fakeLng')) } : null;
  const lat = num(fake?.lat ?? b?.lat, 90), lng = num(fake?.lng ?? b?.lng, 180);
  if (!fake && b && b.off !== true && ((b.lat != null && lat == null) || (b.lng != null && lng == null))) return bad('Bad coordinates');
  try {
    const r = await setSessionLocation(id, b?.off === true ? null : lat, b?.off === true ? null : lng, { testToken: test });
    // newPasses: StreetPass encounters this ping started (0 unless StreetPass is on and someone else with it on is near).
    return Response.json({ ok: true, newPasses: r ? r.passes.filter((p) => p.fresh).length : 0 });
  } catch (e) {
    console.error('location failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
