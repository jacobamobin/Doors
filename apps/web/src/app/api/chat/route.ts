import { runChat, type NodeRef } from '@rooms/core';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/**
 * POST { sessionId, text, chips: NodeRef[] } -> text/event-stream
 *   event: step    data: Step { tool, label, nodes: NodeRef[] }   (one per tool call, as it happens)
 *   event: answer  data: Answer { blocks: Block[], followUps: string[] }
 *   event: done    data: {}
 *   event: error   data: { message }   (instead of answer, if the model call failed)
 * Block and Answer are defined in packages/core/src/blocks.ts.
 */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; text?: string; chips?: NodeRef[] } | null;
  if (!b?.sessionId || typeof b.text !== 'string') return Response.json({ error: 'sessionId and text required' }, { status: 400 });
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => { try { controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { /* client left */ } };
      try {
        await runChat({ sessionId: b.sessionId!, text: b.text!, chips: Array.isArray(b.chips) ? b.chips : [] }, send);
      } catch (e) {
        send('error', { message: String(e) });
        send('done', {});
      }
      try { controller.close(); } catch { /* already closed */ }
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' } });
}
