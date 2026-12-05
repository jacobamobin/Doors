import { runChat, type NodeRef } from '@rooms/core';
import { allow, bad, checkSession, isDemo } from '../_guard';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST { sessionId, text (1-1000 chars), chips: NodeRef[], demo?: true } -> text/event-stream   (demo: also ?demo=1 on the URL or the calling page; StreetPass answers then fall back to sample passes)
 *   event: step    data: Step { tool, label, nodes: NodeRef[] }   (one per tool call, as it happens)
 *   event: answer  data: Answer { blocks: Block[], followUps: string[] }
 *   event: done    data: {}
 *   event: error   data: { message }   (instead of answer, if the model call failed or the 25 s deadline passed)
 * 400 for empty or over-long text, 404 for an unknown session, 429 after 20 chat or draft calls in 5 minutes. Comment lines keep the stream alive.
 */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { sessionId?: string; text?: string; chips?: NodeRef[]; demo?: unknown } | null;
  if (typeof b?.text !== 'string') return bad('sessionId and text required');
  const text = b.text.trim();
  if (text.length < 1 || text.length > 1000) return bad('Write between 1 and 1000 characters.');
  const err = await checkSession(b.sessionId);
  if (err) return err;
  if (!allow(`chat:${b.sessionId}`)) return bad('Slow down a little', 429);
  const enc = new TextEncoder();
  const chips = (Array.isArray(b.chips) ? b.chips : []).filter((c) => c && typeof c.id === 'string' && ['person', 'event', 'place', 'company'].includes(c.kind)).slice(0, 4);
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const send = (event: string, data: unknown) => { if (!closed) try { controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { closed = true; } };
      const beat = setInterval(() => { if (!closed) try { controller.enqueue(enc.encode(': keep-alive\n\n')); } catch { closed = true; } }, 5000);
      try {
        await runChat({ sessionId: b.sessionId!, text, chips, signal: req.signal, demo: isDemo(req, b) }, send);
      } catch (e) {
        console.error('chat failed', String(e));
        send('error', { message: 'Something went wrong. Try again.' });
        send('done', {});
      }
      clearInterval(beat);
      try { controller.close(); } catch { /* already closed */ }
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' } });
}
