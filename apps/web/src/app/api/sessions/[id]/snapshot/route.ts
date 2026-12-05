import { agentEventsAfter, loadGraph } from '@rooms/core';

export const dynamic = 'force-dynamic';

/** GET -> { sessionId, graph: Graph, agentEvents: AgentEvent[] } (all events, oldest first) for demo replay. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const graph = await loadGraph(id);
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
    return Response.json({ error: String(e) }, { status: 404 });
  }
}
