import { agentEventsAfter, itemsAfter, sessionStatus, getCandidates } from '@rooms/core';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Server-sent events. `?after=<agent_events seq>&afterItems=<session_items seq>` (both default 0).
 *   event: agent   data: AgentEvent {seq, at, agent, status, message, url}   id: <seq>
 *   event: item    data: {seq, kind, nodeId, addedAt}                          id: <seq>
 *   event: candidates  data: {status:'ready', candidates: Candidate[]}  (once, while the session is still choosing who it is; same shape as GET /candidates)
 *   event: status  data: {status, pending, running, done, dead, ready (depth 0-1 jobs done), settled (everything drained), pagesRead, sourcesSearched, peopleFound, eventsFound, linksFound} (sent when it changes)
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(req.url);
  let afterAgent = Number(url.searchParams.get('after') ?? 0) || 0;
  let afterItem = Number(url.searchParams.get('afterItems') ?? 0) || 0;
  const enc = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (s: string) => { if (!closed) controller.enqueue(enc.encode(s)); };
      const msg = (event: string, data: unknown, seq?: number) =>
        send(`${seq != null ? `id: ${seq}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      req.signal.addEventListener('abort', () => { closed = true; if (timer) clearTimeout(timer); try { controller.close(); } catch { /* already closed */ } });
      send('retry: 1500\n\n');
      let lastStatus = '';
      let lastBeat = Date.now();
      let sentCandidates = false;
      const tick = async () => {
        if (closed) return;
        try {
          for (const e of await agentEventsAfter(id, afterAgent)) { msg('agent', e, e.seq); afterAgent = e.seq; }
          for (const it of await itemsAfter(id, afterItem)) { msg('item', it, it.seq); afterItem = it.seq; }
          const stObj = await sessionStatus(id);
          if (!sentCandidates && stObj.status === 'candidates') {
            const c = await getCandidates(id);
            if (c?.status === 'ready') { sentCandidates = true; send(`event: candidates\ndata: ${JSON.stringify(c)}\n\n`); }
          }
          const st = JSON.stringify(stObj);
          if (st !== lastStatus) { lastStatus = st; send(`event: status\ndata: ${st}\n\n`); }
          if (Date.now() - lastBeat > 15_000) { send(': keep-alive\n\n'); lastBeat = Date.now(); }
        } catch (e) {
          console.error('stream poll failed', String(e));
        }
        if (!closed) timer = setTimeout(tick, 1000);
      };
      await tick();
    },
    cancel() { closed = true; if (timer) clearTimeout(timer); },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' } });
}
