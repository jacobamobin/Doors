// Usage: tsx scripts/posts-ig.mts [--budget=31]   Instagram-only search for the Stan events, using the hosts' own handles, #hackai and #buildinpublic.
import { handleFromHit, normalizePostUrl, searchWeb, sql } from '../packages/core/src/index';
const budget = Number(process.argv.find((a) => a.startsWith('--budget='))?.split('=')[1] ?? 31);
const db = sql(); let used = 0, stored = 0;
const hostHandles = (await db`select distinct p.instagram from people p join edges e on e.src_id = p.id join events ev on ev.id = e.dst_id where e.kind = 'hosted' and ev.url = 'https://luma.com/hackaistan' and p.instagram is not null`).map((r) => String(r.instagram).replace(/^@/, ''));
const plan: { url: string; name: string; queries: string[] }[] = [
  { url: 'https://luma.com/hackaistan', name: 'HackAI Toronto @ StanHQ', queries: ['site:instagram.com stanhq hackai', 'site:instagram.com #hackai Stan Toronto hackathon', 'site:instagram.com #buildinpublic Stan hackathon Toronto', 'site:instagram.com stanleybystan hackathon', ...hostHandles.slice(0, 3).map((h) => `site:instagram.com ${h} hackai`), 'site:instagram.com "HackAI Toronto" December'] },
  { url: 'https://hackai-toronto.devpost.com/', name: 'Hack AI x Stan', queries: ['site:instagram.com "Hack AI x Stan"', 'site:instagram.com #hackaitoronto', 'site:instagram.com Stan "Canada\'s most competitive AI hackathon"', 'site:instagram.com stan.store hackathon build in public'] },
  { url: 'https://soon-hackathon-f26.devpost.com/', name: 'SOON Hackathon Fall 2026', queries: ['site:instagram.com "SOON Hackathon" Fall 2026', 'site:instagram.com #soonhackathon', 'site:instagram.com soon hackathon Stan build in public', 'site:instagram.com "SOON Hackathon" mansion Canada', 'site:instagram.com #buildinpublic soon hackathon Stan', 'site:instagram.com stanleybystan soon hackathon'] },
];
for (const t of plan) {
  const [ev] = await db`select id from events where merged_into is null and url = any(${[t.url, t.url.replace(/\/$/, '')]}) limit 1`;
  if (!ev) { console.log('no event', t.name); continue; }
  for (const q of t.queries) {
    if (used >= budget) break; used++;
    for (const h of await searchWeb(q, 8).catch(() => [])) {
      const p = normalizePostUrl(h.url); if (!p || p.platform !== 'instagram') continue;
      const handle = handleFromHit(p, h.title, h.snippet);
      const [pe] = handle ? await db`select id from people where lower(instagram) in (${handle}, ${'@' + handle}) limit 1` : [];
      const r = await db`insert into event_posts (event_id, platform, url, author_handle, caption, kind, person_id) values (${ev.id}, 'instagram', ${p.url}, ${handle}, ${(h.snippet || h.title).replace(/\s+/g, ' ').slice(0, 280)}, ${p.kind}, ${pe?.id ?? null}) on conflict (url) do nothing returning id`;
      stored += r.length;
    }
  }
}
console.log(`searches used ${used}, new instagram posts ${stored}`);
await db.end();
