import { sessionSwarm } from '@rooms/core';
import { bad, checkSession } from '../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/sessions/:id/swarm -> { agents: SwarmAgent[], totals, ready, settled }
 * The real agent swarm behind this session: one row per job in session_jobs, nothing simulated.
 * SwarmAgent = { id, kind, label, source: domain|null, status: 'queued'|'running'|'done'|'failed'|'cached',
 *   startedAt: iso|null, finishedAt: iso|null, ms: number|null, found: {people, events, projects, links},
 *   parentId?: string, depth }
 * 'cached' means the job had finished before this session began, so its stored result was reused.
 * totals = { agents, running, queued, done, cached, failed, people, events, projects, sources }
 * (people and events are distinct ids across all results). ready and settled are the same as GET /status (settled: the person is
 * picked, nothing is queued, running or still delivering, and the session has been quiet briefly).
 * Poll-safe: one lean query per call, shared by callers within 300 ms; a settled swarm is served from memory for 5 s.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  try {
    return Response.json(await sessionSwarm(id), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('swarm failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
