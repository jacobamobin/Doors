import { loadGraph } from '@rooms/core';

export const dynamic = 'force-dynamic';

/** -> Graph (already filtered: no hidden people, none under 0.6 confidence) */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    return Response.json(await loadGraph(id));
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 404 });
  }
}
