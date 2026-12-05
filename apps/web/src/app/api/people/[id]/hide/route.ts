import { hidePerson } from '@rooms/core';

export const dynamic = 'force-dynamic';

/** POST -> { ok: true }. The person stays hidden through every later crawl. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: 'bad id' }, { status: 400 });
  const ok = await hidePerson(id);
  return ok ? Response.json({ ok: true }) : Response.json({ error: 'unknown person' }, { status: 404 });
}
