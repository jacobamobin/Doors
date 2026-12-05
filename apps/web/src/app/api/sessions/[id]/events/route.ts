import { addEventUrl } from '@rooms/core';

export const dynamic = 'force-dynamic';

/** POST { url } -> { ok: true, outcome: 'queued'|'attached'|'reused'|'capped', kind } ; 400 when the url is not usable */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const b = (await req.json().catch(() => null)) as { url?: unknown } | null;
  if (typeof b?.url !== 'string') return Response.json({ error: 'url required' }, { status: 400 });
  const r = await addEventUrl(id, b.url).catch(() => null);
  if (!r) return Response.json({ error: 'That does not look like an event link.' }, { status: 400 });
  return Response.json({ ok: true, ...r });
}
