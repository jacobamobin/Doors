import { personDetail } from '@rooms/core';
import { UUID, bad, checkSession } from '../../../../_guard';

export const dynamic = 'force-dynamic';

/**
 * GET /api/sessions/:id/people/:personId -> PersonDetail (404 unknown or hidden person)
 * { person: {id, name, photo, headline, location, sample, tags: [{tag, sourceId, readBy}]},
 *   socials: [{kind: devpost|github|linkedin|site|x|other, url, handle, sourceId}],
 *   roles: [{company, companyId, title, start, end, sourceId, quote}], schools: [{school, start, end, sourceId, quote}],
 *   projects: [{id, name, tagline, event: {id, name}|null, date, teammates: [{id, name, photo}], prizes, url, sourceId}],
 *   events: [{id, name, date, place, role: attended|organised|judged|spoke|mentored|won, url, sourceId}],
 *   people: [{id, name, photo, shared, projects, events}],
 *   toViewer: {tier: self|known|oneHop|outside, via: [{id, name}], evidence: [{text, sourceId}], sharedEvents: [{id, name, date}], mutualPeople: [{id, name}]},
 *   sources: [{id, url, domain, title, readBy: parser|qwen-telus, recalled}],
 *   freshness: {lastResearchedAt, agentRunsQueued, agentRunsDone, requested}, revision }
 * Any person in the database, tier relative to the session's picked person. No model call. Opening someone no agent has read asks the
 * GPU agents for them (requested: true); poll and refresh when revision changes.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; personId: string }> }) {
  const { id, personId } = await params;
  const err = await checkSession(id);
  if (err) return err;
  if (!UUID.test(personId)) return bad('Invalid person id');
  try {
    const d = await personDetail(id, personId);
    return d ? Response.json(d, { headers: { 'Cache-Control': 'no-store' } }) : bad('Unknown person', 404);
  } catch (e) {
    console.error('person failed', String(e).slice(0, 200));
    return bad('Temporarily unavailable', 503);
  }
}
