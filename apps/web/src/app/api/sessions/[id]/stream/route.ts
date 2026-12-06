import { agentEventsAfter, itemsAfter, sessionStatus, getCandidates, loadGraph } from '@rooms/core';
import { checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Server-sent events. 404 JSON for an unknown session. Resume with `?after=<agent seq>&afterItems=<item seq>` or the standard Last-Event-ID header.
 * Every event's id is a combined cursor "<agent seq>.<item seq>", so one id resumes both streams.
 *   event: agent       data: AgentEvent {seq, at, agent, status, message, url}
 *   event: item        data: {seq, kind, nodeId, addedAt}
 *   event: candidates  data: {status:'ready', candidates, stillLooking?}   (while the session is still choosing who it is, each time the list changes; same shape as GET /candidates)
 *   event: status      data: {status, pending, running, done, dead, ready, settled, pagesRead, sourcesSearched, peopleFound, eventsFound, linksFound} (sent when it changes)
 *   event: graph       data: Graph   (once, the first time `ready` flips true; same shape as GET /graph, so no extra fetch is needed)
 * ready = depth 0-1 jobs are done; settled = everything drained (the final status event, after which the stream ends with `retry: 20000` if nothing changes for 60 s).
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  const url = new URL(req.url);
  const last = (req.headers.get('last-event-id') ?? '').match(/^(\d+)\.(\d+)$/);
  let afterAgent = Number(url.searchParams.get('after') ?? last?.[1] ?? 0) || 0;
  let afterItem = Number(url.searchParams.get('afterItems') ?? last?.[2] ?? 0) || 0;
  const enc = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (s: string) => { if (!closed) try { controller.enqueue(enc.encode(s)); } catch { closed = true; } };
      const cursor = () => `${afterAgent}.${afterItem}`;
      const msg = (event: string, data: unknown, withId = true) => send(`${withId ? `id: ${cursor()}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const stop = () => { closed = true; if (timer) clearTimeout(timer); try { controller.close(); } catch { /* already closed */ } };
      req.signal.addEventListener('abort', stop);
      send('retry: 1500\n\n');
      let lastStatus = '';
      let lastBeat = Date.now();
      let lastChange = Date.now();
      let sentCandidates = '';
      let candAt = 0;
      const openedAt = Date.now();
      let sentGraph = false;
      const mono: Record<string, number> = {};
      const tick = async () => {
        if (closed) return;
        try {
          for (const e of await agentEventsAfter(id, afterAgent)) { afterAgent = e.seq; msg('agent', e); lastChange = Date.now(); }
          for (const it of await itemsAfter(id, afterItem)) { afterItem = it.seq; msg('item', it); lastChange = Date.now(); }
          const stObj = await sessionStatus(id);
          // The list again whenever it changes while the visitor is choosing (a lookup that finishes after the cap still lands), checked every 2.5 s.
          if (stObj.status === 'candidates' && Date.now() - candAt > 2500 && Date.now() - openedAt < 120_000) {
            candAt = Date.now();
            const c = await getCandidates(id);
            const key = c?.status === 'ready' ? JSON.stringify([c.candidates.map((x) => x.id), !!c.stillLooking]) : '';
            if (c?.status === 'ready' && key !== sentCandidates) { sentCandidates = key; send(`event: candidates\ndata: ${JSON.stringify(c)}\n\n`); }
            if (c?.status !== 'ready') candAt = 0; // still pending: ask again on the next tick
          }
          if (stObj.ready && !sentGraph) {
            sentGraph = true;
            try {
              const g = await loadGraph(id, { fresh: true });
              send(`id: ${cursor()}\nevent: graph\ndata: ${JSON.stringify(g)}\n\n`);
              // From here on the totals agree with the graph the client just received and never go down.
              mono.peopleFound = Math.max(0, Object.keys(g.people).length - (g.people[g.meId] ? 1 : 0));
              mono.eventsFound = Object.keys(g.events).length;
            } catch { sentGraph = false; }
          }
          for (const k of ['pagesRead', 'sourcesSearched', 'peopleFound', 'eventsFound', 'linksFound'] as const) {
            mono[k] = Math.max(mono[k] ?? 0, stObj[k] as number);
            (stObj as Record<string, unknown>)[k] = mono[k];
          }
          const st = JSON.stringify(stObj);
          if (st !== lastStatus) { lastStatus = st; lastChange = Date.now(); send(`id: ${cursor()}\nevent: status\ndata: ${st}\n\n`); }
          if (Date.now() - lastBeat > 15_000) { send(': keep-alive\n\n'); lastBeat = Date.now(); }
          // Nothing left to do and nothing new for a minute: end the stream; the client reconnects (slowly) if it still wants updates.
          if (stObj.settled && Date.now() - lastChange > 60_000) { send('retry: 20000\n\n'); stop(); return; }
        } catch (e) {
          console.error('stream poll failed', String(e));
        }
        if (!closed) timer = setTimeout(tick, sentGraph ? 1000 : 700);
      };
      await tick();
    },
    cancel() { closed = true; if (timer) clearTimeout(timer); },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' } });
}
