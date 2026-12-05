import { setSessionLocation } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * POST { lat: number, lng: number } -> { ok: true }   location is on: store it and check presence at a running event
 * POST { lat: null, lng: null }     -> { ok: true }   location is off: coordinates forgotten and "You're here now" removed for this person
 * (POST {} or { off: true } also means off). 400 for bad numbers, 404 for an unknown session.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  const b = (await req.json().catch(() => null)) as { lat?: unknown; lng?: unknown; off?: unknown } | null;
  const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max ? v : null);
  const lat = num(b?.lat, 90), lng = num(b?.lng, 180);
  if (b && b.off !== true && ((b.lat != null && lat == null) || (b.lng != null && lng == null))) return bad('Bad coordinates');
  try {
    await setSessionLocation(id, b?.off === true ? null : lat, b?.off === true ? null : lng);
    return Response.json({ ok: true });
  } catch (e) {
    console.error('location failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
