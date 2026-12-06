import { worldCounts } from '@rooms/core';

export const dynamic = 'force-dynamic';

/**
 * GET /api/stats/world -> { people, projects, events, ties, edges, sourcePages, agentRuns, tokensOnTelus, modelCalls, toolCalls, steps, brightDataRequests, at }
 * Real global counts for the landing page, cached 60 s. ties = person-to-person ties (teammate edges); edges = every evidence-backed link of any
 * kind (attended, hosted, role at, works at, teammate), each with a source page; hidden ones are left out. agentRuns and tokensOnTelus are the GPU swarm's.
 */
export async function GET() {
  try {
    return Response.json(await worldCounts(), { headers: { 'Cache-Control': 'public, max-age=30, s-maxage=60' } });
  } catch (e) {
    console.error('world counts failed', String(e));
    return Response.json({ error: 'Temporarily unavailable' }, { status: 503 });
  }
}
