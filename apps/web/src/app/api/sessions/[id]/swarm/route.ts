import { agentTotals, sessionSwarm } from '@rooms/core';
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
 * Poll-safe: answered from memory (stale-while-revalidate: a view up to 8 s old is returned at once while one refresh runs behind it; every row
 * is still a real row). Pick warms it, so the first poll after pick does not wait on a cold read. A settled swarm is kept 5 s.
 * At pick (additive): rows marked stored (recalled, ms null) are served straight from storage before this session links them: jobs this
 * person's earlier sessions finished, and stored pages about the person. totals.stored counts them. run.planned = true with the configured
 * maxWidth/seconds until the worker claims the run (width/inUse null until measured).
 * Additive (docs/swarm.md): each agent may carry url, title, recalled (read from a stored copy; ms is null for those) and, for GPU agents,
 * gpu = { role, slot 1..128, goal, steps: [{ tool, arg, ms, bytes, ok, note? }], model, ranOn: 'TELUS GPU', promptTokens, completionTokens, found };
 * totals.pages = distinct pages read. gpu = { session: AgentTotals, global: AgentTotals } (agentRuns, pagesRead, tokensOnTelus, byRole,
 * tiesAdded, rolesAdded, verifierChecked/Rejected/RejectionRate) and revision (grows whenever an agent writes; refresh when it changes).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const err = await checkSession(id);
  if (err) return err;
  try {
    const [swarm, session, global] = await Promise.all([sessionSwarm(id), agentTotals(id).catch(() => null), agentTotals().catch(() => null)]);
    return Response.json({ ...swarm, gpu: { session, global }, revision: session?.revision ?? 0 }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('swarm failed', String(e));
    return bad('Temporarily unavailable', 503);
  }
}
