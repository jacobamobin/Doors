import { companyById, companyDoor } from '@rooms/core';
import { allow, bad, checkSession, UUID } from '../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/companies/:id?sessionId=uuid
 *   -> { company: { id, name, lat, lng, area, tags, peopleCount, knownCount, sponsorOf, url, logoUrl, address }, door: DoorResponse }
 *   door = same shape as POST /api/door: { target: {kind:'company', id}, known[], oneHop[], outside[], researching: false }, each row
 *   { personId, via, evidence: {text, sourceUrl}[], score, person, viaPerson|null }. Known = people there you know (teammate first), oneHop = reachable
 *   through someone you know (via), outside = everyone else there stated on their own profile, recruiters and managers first.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const sessionId = new URL(req.url).searchParams.get('sessionId');
  if (!UUID.test(id)) return bad('Bad company id');
  const err = await checkSession(sessionId);
  if (err) return err;
  if (!allow(`company:${sessionId}`, 120)) return bad('Slow down a little', 429);
  const [company, door] = await Promise.all([companyById(id).catch(() => null), companyDoor(sessionId!, id).catch(() => null)]);
  if (!company || !door) return bad('Unknown company', 404);
  return Response.json({ company: { ...company, knownCount: door.known.length }, door });
}
