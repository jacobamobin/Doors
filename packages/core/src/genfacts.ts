// Small counted facts for composable blocks (read-only).
import { sql } from './sql';
import { techKey } from './hackdeep';

/** The technologies most projects at a hackathon list (merged events included), most used first. */
export async function topTech(eventId: string, limit = 6): Promise<{ name: string; projects: number }[]> {
  const rows = await sql()`select t, count(*)::int n from projects p, unnest(p.built_with) t
    where p.event_id in (select id from events where id = ${eventId} or merged_into = ${eventId}) group by t`;
  const by = new Map<string, { name: string; projects: number }>();
  for (const r of rows) {
    const k = techKey(r.t as string);
    if (!k) continue;
    const cur = by.get(k);
    if (cur) cur.projects += r.n as number; else by.set(k, { name: r.t as string, projects: r.n as number });
  }
  return [...by.values()].sort((a, b) => b.projects - a.projects).slice(0, limit);
}
