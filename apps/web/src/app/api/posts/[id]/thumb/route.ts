import { sql } from '@rooms/core';
import { bad, UUID } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/posts/:id/thumb -> the post's small stored preview image (at most 480 px wide, WebP or JPEG), cached for a week.
 * One image per public post, taken from the platform's own preview URL; never video, never a profile photo. 404 when there is none
 * or the post is hidden.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return bad('Bad post id');
  const rows = await sql()<{ mime: string; bytes: Buffer }[]>`select t.mime, t.bytes from post_thumbs t join event_posts p on p.id = t.post_id where t.post_id = ${id} and not p.hidden`.catch(() => null);
  if (!rows) return bad('Temporarily unavailable', 503);
  if (!rows[0]) return bad('No preview', 404);
  return new Response(new Uint8Array(rows[0].bytes), { headers: { 'Content-Type': rows[0].mime, 'Cache-Control': 'public, max-age=604800, immutable' } });
}
