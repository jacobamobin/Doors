import { sessionStatus } from '@rooms/core';

export const dynamic = 'force-dynamic';

/** -> { status, pending, running, done, dead } job counts for this session. Ready when pending + running is 0. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return Response.json(await sessionStatus(id));
}
