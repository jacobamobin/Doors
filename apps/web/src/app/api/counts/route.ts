import { sql } from '@rooms/core';

export const dynamic = 'force-dynamic';

type Counts = { people: number; projects: number; events: number; ties: number; pages: number };
let cached: { at: number; counts: Counts } | null = null;
let inflight: Promise<Counts> | null = null;
const TTL_MS = 60_000;

async function read(): Promise<Counts> {
  const [r] = await sql()`select
    (select count(*)::int from people where not hidden) as people,
    (select count(*)::int from projects) as projects,
    (select count(*)::int from events where merged_into is null) as events,
    (select count(*)::int from edges where not hidden) as ties,
    (select count(*)::int from sources) as pages`;
  return { people: r.people, projects: r.projects, events: r.events, ties: r.ties, pages: r.pages };
}

/** -> { people, projects, events, ties, pages }: what the database holds, for the landing page (cached a minute). */
export async function GET() {
  if (cached && Date.now() - cached.at < TTL_MS) return Response.json(cached.counts, { headers: { 'cache-control': 'public, max-age=60' } });
  try {
    inflight ??= read().finally(() => { inflight = null; });
    const counts = await inflight;
    cached = { at: Date.now(), counts };
    return Response.json(counts, { headers: { 'cache-control': 'public, max-age=60' } });
  } catch {
    if (cached) return Response.json(cached.counts);
    return Response.json({ error: 'Temporarily unavailable' }, { status: 503 });
  }
}
