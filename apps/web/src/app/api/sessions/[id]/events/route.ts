import { addEventUrl } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/** POST { url } -> { ok: true, outcome: 'queued'|'attached'|'reused'|'capped', kind } ; 400 when the url is not a Luma or Devpost hackathon https link, 404 for an unknown session */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  const b = (await req.json().catch(() => null)) as { url?: unknown } | null;
  if (typeof b?.url !== 'string' || b.url.length > 500) return bad('url required');
  const r = await addEventUrl(id, b.url).catch(() => null);
  if (!r) return bad('That does not look like a Luma or Devpost event link.');
  return Response.json({ ok: true, ...r });
}
