import { listPersonPosts } from '@rooms/core';
import { bad, UUID } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/people/:id/posts?limit=30 -> { posts: EventPost[] }   newest first, each with `eventId` and `eventName`.
 * Public posts the person authored, collaborated on, is tagged in or is @mentioned in. A post is tied to a person only through a handle
 * linked to them by evidence (the handle is on their own public profiles, or the same username with a matching display name), never by
 * name alone and never by anything in the media. 404 for an unknown or hidden person.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return bad('Bad person id');
  const lim = Number(new URL(req.url).searchParams.get('limit'));
  const posts = await listPersonPosts(id, { limit: Number.isFinite(lim) && lim > 0 ? lim : 30 }).catch(() => 'err' as const);
  if (posts === 'err') return bad('Temporarily unavailable', 503);
  if (!posts) return bad('Unknown person', 404);
  return Response.json({ posts }, { headers: { 'Cache-Control': 'public, max-age=30' } });
}
