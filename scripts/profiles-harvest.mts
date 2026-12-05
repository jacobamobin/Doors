// Usage: tsx --env-file=.env scripts/profiles-harvest.mts [--source=devpost|github] [--limit=800] [--minutes=8]
// Reads each person's own public profile page by plain fetch (Devpost profile, then GitHub's HTML profile page; no API key, no sign-in)
// and stores the links they list (LinkedIn, GitHub, X, Instagram, TikTok, YouTube, personal site) in person_links, plus location, bio and
// skills. These links are the evidence that ties a social handle to a person. Profile photos are never read.
// Order: people in Jacob Mobin's graph, then people at the Stan events, then by number of events. At most 4 requests in flight.
// Resumable: people.profiles_read records each page read; a trimmed copy of each page is cached in `sources`.
import { classifyLink, parseDevpostProfilePage, parseGithubProfile, sql, type ProfileFacts } from '../packages/core/src/index';
import { priorityIds, Semaphore } from './posts-lib.mts';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const source = arg('source', 'devpost') as 'devpost' | 'github', limit = Number(arg('limit', '800')), minutes = Number(arg('minutes', '8'));
const deadline = Date.now() + minutes * 60_000;
const db = sql();
// --set=priority: only the demo's priority people (posts-lib priorityIds).
const only = process.argv.includes('--set=priority') ? await priorityIds() : null;
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const STAN = ['https://luma.com/hackaistan', 'https://soon-hackathon.devpost.com', 'https://soon-hackathon-f26.devpost.com', 'https://hackai-to.devpost.com', 'https://hackai-toronto.devpost.com'];

const field = source === 'devpost' ? 'devpost' : 'github';
const rows = await db<{ id: string; u: string }[]>`
  with jacob as (select distinct i.node_id as id from session_items i join sessions s on s.id = i.session_id join people p on p.id = s.person_id
      where lower(p.devpost) = 'jacobamobin' and not s.test and i.kind = 'person'),
    stan as (select distinct e.src_id as id from edges e join events ev on ev.id = e.dst_id where rtrim(ev.url, '/') = any(${STAN}) and e.src_kind = 'person' and not e.hidden),
    n as (select src_id as id, count(*) as k from edges where src_kind = 'person' and dst_kind = 'event' and not hidden group by src_id)
  select p.id, ${db.unsafe(field)} as u from people p left join n on n.id = p.id
  where not p.hidden and (${only}::uuid[] is null or p.id = any(${only}::uuid[])) and ${db.unsafe(field)} is not null and not (p.profiles_read ? ${source})
  order by (p.id in (select id from jacob)) desc, (p.id in (select id from stan)) desc, coalesce(n.k, 0) desc, p.created_at
  limit ${limit}`;
log(`${rows.length} ${source} profiles to read`);

const pool = new Semaphore(4);
let stop = false, read = 0, missing = 0, links = 0, errors = 0;
const counts: Record<string, number> = {};
const trim = (html: string) => {
  if (source === 'devpost') { const i = html.indexOf('<div id="portfolio-header"'), j = html.indexOf('<div id="software-entries"'); return i >= 0 ? html.slice(i, j > i ? j : i + 20000) : ''; }
  const i = html.indexOf('<div class="js-profile-editable-area'), j = html.indexOf('</ul>', html.indexOf('class="vcard-details')) + 5;
  return i >= 0 ? html.slice(i, j > i ? j : i + 20000) : '';
};

async function one(r: { id: string; u: string }) {
  if (stop || Date.now() > deadline) return;
  const url = source === 'devpost' ? `https://devpost.com/${r.u}` : `https://github.com/${r.u}`;
  await new Promise((res) => setTimeout(res, 250 + Math.random() * 500));
  let res: Response;
  try { res = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(20_000) }); } catch (e) { errors++; return; }
  if (res.status === 429 || res.status === 403) { stop = true; log(`${source}: HTTP ${res.status}, stopping this batch`); return; }
  if (res.status === 404) { missing++; await db`update people set profiles_read = profiles_read || ${db.json({ [source]: new Date().toISOString() })} where id = ${r.id}`; return; }
  if (!res.ok) { errors++; return; }
  const html = await res.text();
  const facts: ProfileFacts | null = source === 'devpost' ? parseDevpostProfilePage(html) : parseGithubProfile(html);
  const t = trim(html);
  if (t) await db`insert into sources (url, host, title, html, markdown, fetched_at) values (${url}, ${new URL(url).host}, ${`${r.u} profile`}, ${t.replace(/\0/g, '')}, ${''}, now())
    on conflict (url) do update set html = excluded.html, fetched_at = now()`;
  read++;
  if (facts) {
    const src = url.replace(/^https:\/\//, '');
    // A person's own page linking back to the same profile adds nothing. One multi-row insert per person.
    const keep = facts.links.filter((l) => !((l.platform === 'devpost' && source === 'devpost') || (l.platform === 'github' && source === 'github' && l.handle === r.u.toLowerCase())));
    if (keep.length) {
      const ins = await db<{ platform: string }[]>`insert into person_links ${db(keep.map((l) => ({ person_id: r.id, platform: l.platform, handle: l.handle, url: l.url, source: src })))} on conflict do nothing returning platform`;
      for (const x of ins) { links++; counts[x.platform] = (counts[x.platform] ?? 0) + 1; }
    }
    const pick = (p: string) => facts.links.find((l) => l.platform === p)?.handle ?? null;
    const site = facts.links.find((l) => l.platform === 'site')?.url ?? null;
    await db`update people set location = coalesce(location, ${facts.location}), bio = coalesce(bio, ${facts.bio}),
      skills = case when cardinality(skills) = 0 then ${facts.skills} else skills end, linkedin = coalesce(linkedin, ${pick('linkedin')}),
      x = coalesce(x, ${pick('x')}), instagram = coalesce(instagram, ${pick('instagram')}), site = coalesce(site, ${site}),
      company = coalesce(company, ${source === 'github' ? facts.company : null}), profiles_read = profiles_read || ${db.json({ [source]: new Date().toISOString() })} where id = ${r.id}`;
    // A GitHub username found on Devpost fills the field unless another person already holds it.
    const gh = pick('github');
    if (gh && source === 'devpost') await db`update people set github = ${gh} where id = ${r.id} and github is null and not exists (select 1 from people o where lower(o.github) = ${gh})`.catch(() => undefined);
  } else await db`update people set profiles_read = profiles_read || ${db.json({ [source]: new Date().toISOString() })} where id = ${r.id}`;
  if (read % 100 === 0) log(`read ${read}, links ${links}`, JSON.stringify(counts));
}
await Promise.all(rows.map((r) => pool.run(() => one(r))));
log(`${source}: read ${read}, not found ${missing}, errors ${errors}, new links ${links}`, JSON.stringify(counts));
const [t] = await db`select count(*) filter (where profiles_read ? 'devpost')::int as devpost, count(*) filter (where profiles_read ? 'github')::int as github,
  (select count(*)::int from person_links) as links, count(*) filter (where linkedin is not null)::int as linkedin from people`;
log('totals', JSON.stringify(t));
await db.end();
void classifyLink;
