import { listPosts, type PostsBy } from '@rooms/core';
import { bad, UUID } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/events/:id/posts?by=all|organisers|people -> { posts: { url, embedUrl|null, platform: 'instagram'|'x'|'tiktok'|'linkedin'|'youtube',
 *   author: string|null, personId: string|null, caption: string|null, postedAt: string|null, kind: 'reel'|'post'|'video',
 *   mentions: { handle, personId|null, name|null }[], hashtags: string[], thumbUrl: string|null, likeCount: number|null }[] }   newest first, at most 30.
 * Public posts found through web search and read from public embed pages (no sign-in). `by=organisers` keeps posts from the event's own
 * accounts and hosts, `by=people` everyone else's. `personId` (and a mention's `personId`) is set only when the handle is linked to a person
 * by evidence on their own public profiles.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return bad('Bad event id');
  const raw = new URL(req.url).searchParams.get('by') ?? 'all';
  const by: PostsBy | null = raw === 'organisers' || raw === 'organizers' ? 'organisers' : raw === 'people' ? 'people' : raw === 'all' ? 'all' : null;
  if (!by) return bad('by must be all, organisers or people');
  const posts = await listPosts(id, 30, by).catch(() => null);
  if (!posts) return bad('Temporarily unavailable', 503);
  return Response.json({ posts }, { headers: { 'Cache-Control': 'public, max-age=30' } });
}
