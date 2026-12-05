import { worldCounts } from '@rooms/core';

export const dynamic = 'force-dynamic';

/**
 * GET /api/stats/world -> { people, projects, events, ties, sourcePages, agentRuns, tokensOnTelus, at }
 * Real global counts for the landing page (ties = teammate edges; agentRuns and tokensOnTelus are the GPU swarm's). Cached 60 s.
 */
export async function GET() {
  try {
    return Response.json(await worldCounts(), { headers: { 'Cache-Control': 'public, max-age=30, s-maxage=60' } });
  } catch (e) {
    console.error('world counts failed', String(e));
    return Response.json({ error: 'Temporarily unavailable' }, { status: 503 });
  }
}
