// Usage: tsx scripts/posts-ingest.mts [--budget=150] [--dry]
// Finds PUBLIC posts about events through web search only (Firecrawl search). No login, no media download, no profile scraping, nothing with faces.
// Stores the link, the author handle as the result shows it, a caption snippet and the kind. A post is linked to a person only when its handle
// equals the instagram or x handle already stored on that person (from their Devpost or GitHub links). Never guessed from names.
import { handleFromHit, LUMA_GOING, normalizePostUrl, searchWeb, sql } from '../packages/core/src/index';

const budget = Number(process.argv.find((a) => a.startsWith('--budget='))?.split('=')[1] ?? 150);
const dry = process.argv.includes('--dry');
const only = process.argv.find((a) => a.startsWith('--group='))?.split('=')[1];
let used = 0;
const db = sql();

type Target = { id: string; name: string; extra: string[]; group: string };
const targets: Target[] = [];
const add = async (group: string, where: ReturnType<typeof db>, extra: string[] = []) => {
  for (const e of (await where) as unknown as { id: string; name: string }[]) if (!targets.some((t) => t.id === e.id)) targets.push({ id: e.id, name: e.name, extra, group });
};
// 1. The Stan events, 2. the events Jacob is registered for, 3. the largest recent Toronto hackathons.
await add('stan', db`select id, name from events where merged_into is null and (url in ('https://luma.com/hackaistan', 'https://hackai-toronto.devpost.com/', 'https://hackai-to.devpost.com/') or name ilike '%SOON Hackathon%' or name ilike '%hack ai x stan%') order by starts_at desc`, ['stanleybystan', 'stan.store']);
await add('mine', db`select e.id, e.name from edges ed join events e on e.id = ed.dst_id join people p on p.id = ed.src_id where lower(p.devpost) = 'jacobamobin' and ed.kind = 'attended' and ed.evidence like ${LUMA_GOING + '%'}`);
await add('big', db`select id, name from events where city and merged_into is null and (kind = 'hackathon' or 'hackathon' = any(tags)) and starts_at between now() - interval '12 months' and now() order by attendee_count desc nulls last limit 10`);
console.log('targets:', targets.map((t) => `${t.group}:${t.name}`));

const STOP = new Set(['toronto', 'hackathon', 'the', 'and', 'with', 'for', 'from', 'meetup', 'night', 'event']);
const tokens = (name: string) => name.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length >= 5 && !STOP.has(w));
const relevant = (t: Target, text: string) => {
  const h = text.toLowerCase();
  return tokens(t.name).some((w) => h.includes(w)) || (/\bsoon\b/i.test(t.name) && /\bsoon\b/.test(h) && /hack/.test(h)) || (/stan/i.test(t.name) && /\bstan\b/.test(h) && /hack/.test(h));
};
const monthDate = (s: string) => { const m = s.match(/\b(?:on |· )?((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}, \d{4})/); const d = m ? Date.parse(m[1]) : NaN; return Number.isFinite(d) ? new Date(d).toISOString() : null; };

const people = await db`select id, instagram, x from people where instagram is not null or x is not null`;
const byHandle = new Map<string, string>();
for (const p of people) { for (const h of [p.instagram, p.x]) if (h) byHandle.set(String(h).toLowerCase().replace(/^@|.*\//, ''), p.id as string); }

let found = 0, stored = 0, linked = 0;
for (const t of targets) {
  if (only && t.group !== only) continue;
  const hash = '#' + t.name.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w)).slice(0, 2).join('');
  const queries = [`site:instagram.com "${t.name}"`, `site:instagram.com ${hash}`, `"${t.name}" site:x.com`, `"${t.name}" site:tiktok.com`, `"${t.name}" site:linkedin.com/posts`, `"${t.name}" site:youtube.com`, ...t.extra.map((x) => `site:instagram.com ${x} "${t.name}"`)]
    .slice(0, t.group === 'stan' ? 7 : t.group === 'mine' ? 4 : 3);
  for (const q of queries) {
    if (used >= budget) break;
    used++;
    const hits = await searchWeb(q, 8).catch(() => []);
    for (const h of hits) {
      const p = normalizePostUrl(h.url);
      if (!p || !relevant(t, `${h.title} ${h.snippet}`)) continue;
      found++;
      const handle = handleFromHit(p, h.title, h.snippet);
      const personId = handle ? byHandle.get(handle) ?? null : null;
      if (dry) { console.log('  ', p.platform, p.url, handle, personId ? 'LINKED' : ''); continue; }
      const r = await db`insert into event_posts (event_id, platform, url, author_handle, author_name, caption, posted_at, kind, person_id)
        values (${t.id}, ${p.platform}, ${p.url}, ${handle}, ${null}, ${h.snippet.replace(/\s+/g, ' ').slice(0, 280) || h.title.slice(0, 280)}, ${monthDate(`${h.title} ${h.snippet}`)}, ${p.kind}, ${personId})
        on conflict (url) do nothing returning id`;
      if (r.length) { stored++; if (personId) linked++; }
    }
  }
  if (!dry) await db`update events set post_count = (select count(*) from event_posts where event_id = ${t.id}) where id = ${t.id}`;
}
console.log(`searches used ${used}/${budget}; result posts matched ${found}; stored ${stored}; linked to a person ${linked}`);
const per = await db`select e.name, count(*)::int n from event_posts p join events e on e.id = p.event_id group by e.name order by n desc`;
console.log(per.map((r) => `${r.name}: ${r.n}`).join('\n'));
await db.end();
