import { listPosts } from '@rooms/core';
import { bad, UUID } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/events/:id/posts -> { posts: { url, embedUrl|null, platform: 'instagram'|'x'|'tiktok'|'linkedin'|'youtube', author: string|null,
 *   personId: string|null, caption: string|null, postedAt: string|null, kind: 'reel'|'post'|'video' }[] }   newest first, at most 30.
 * Public posts found through web search only; `personId` is set only when the post's handle is on a person's own Devpost or GitHub links.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return bad('Bad event id');
  const posts = await listPosts(id).catch(() => null);
  if (!posts) return bad('Temporarily unavailable', 503);
  return Response.json({ posts }, { headers: { 'Cache-Control': 'public, max-age=30' } });
}
