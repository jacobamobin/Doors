import { agentEventsAfter, loadGraph } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/** GET -> { sessionId, graph: Graph, agentEvents: AgentEvent[] } (all events, oldest first) for demo replay. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  try {
    const graph = await loadGraph(id, { fresh: true });
    const agentEvents: Awaited<ReturnType<typeof agentEventsAfter>> = [];
    for (let after = 0; ; ) {
      const page = await agentEventsAfter(id, after);
      if (!page.length) break;
      agentEvents.push(...page);
      after = page[page.length - 1].seq;
      if (agentEvents.length > 5000) break;
    }
    return Response.json({ sessionId: id, graph, agentEvents });
  } catch (e) {
    console.error('snapshot failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
