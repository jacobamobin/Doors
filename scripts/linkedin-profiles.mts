// Usage: tsx --env-file=.env scripts/linkedin-profiles.mts [--limit=60] [--minutes=8]
// Public LinkedIn profile fields (headline, current title and company, school, location, about) for people whose own Devpost or GitHub
// page links their LinkedIn profile. No sign-in and no cookies: LinkedIn's logged-out profile page answers this machine with HTTP 999
// (auth wall), so profiles are read through Firecrawl's hosted scrape of linkedin.com/in/<slug> (10 credits each, its own share of the cap).
// Contact details in that answer are never read or stored. Order: Jacob Mobin's graph, the Stan events, judges of Toronto hackathons, then by number of
// events. Stops at --max (default 1200) profiles read in total, the approved budget.
import { parseLinkedInMarkdown, sql } from '../packages/core/src/index';
import { BudgetSpent, creditsUsed, FIRECRAWL_CAP, priorityIds, Semaphore } from './posts-lib.mts';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const max = Number(arg('max', '1200')), limit = Number(arg('limit', '60')), deadline = Date.now() + Number(arg('minutes', '8')) * 60_000;
export const LINKEDIN_CAP = Number(process.env.SOCIAL_LINKEDIN_CAP ?? 12000);
const db = sql();
// --set=priority: only the demo's priority people (posts-lib priorityIds).
const only = process.argv.includes('--set=priority') ? await priorityIds() : null;
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);
const STAN = ['https://luma.com/hackaistan', 'https://soon-hackathon.devpost.com', 'https://soon-hackathon-f26.devpost.com', 'https://hackai-to.devpost.com', 'https://hackai-toronto.devpost.com'];

const rows = await db<{ id: string; slug: string }[]>`
  with jacob as (select distinct i.node_id as id from session_items i join sessions s on s.id = i.session_id join people p on p.id = s.person_id
      where lower(p.devpost) = 'jacobamobin' and not s.test and i.kind = 'person'),
    stan as (select distinct e.src_id as id from edges e join events ev on ev.id = e.dst_id where rtrim(ev.url, '/') = any(${STAN}) and e.src_kind = 'person' and not e.hidden),
    judges as (select distinct ed.src_id as id from edges ed join events ev on ev.id = ed.dst_id where ed.kind = 'role_at' and ed.evidence ilike 'judge at%'
      and not ed.hidden and ev.kind = 'hackathon' and ev.lat between 43.3 and 44.2 and ev.lng between -80.1 and -78.7),
    n as (select src_id as id, count(*) as k from edges where src_kind = 'person' and dst_kind = 'event' and not hidden group by src_id)
  select p.id, p.linkedin as slug from people p left join n on n.id = p.id
  where not p.hidden and (${only}::uuid[] is null or p.id = any(${only}::uuid[])) and p.linkedin is not null and not (p.profiles_read ? 'linkedin')
  order by (p.id in (select id from jacob)) desc, (p.id in (select id from stan)) desc, (p.id in (select id from judges)) desc, coalesce(n.k, 0) desc limit ${limit}`;
const [{ done }] = await db`select count(*)::int as done from people where profiles_read ? 'linkedin'`;
if (done >= max) { log(`${done} profiles read, the approved ${max} is reached`); await db.end(); process.exit(0); }
rows.splice(max - done);
log(`${rows.length} LinkedIn profiles to read (${done} read before)`);

const spent = async () => (await db`select coalesce(sum(credits), 0)::int as n from firecrawl_ledger where kind = 'linkedin'`)[0].n as number;
const pool = new Semaphore(3);
let filled = 0, empty = 0, stop = false;
await Promise.all(rows.map((r) => pool.run(async () => {
  if (stop || Date.now() > deadline) return;
  try {
    if ((await spent()) + 10 > LINKEDIN_CAP || (await creditsUsed()) + 10 > FIRECRAWL_CAP) throw new BudgetSpent('LinkedIn share of the cap reached');
    const url = `https://www.linkedin.com/in/${r.slug}/`;
    const res = await fetch('https://api.firecrawl.dev/v2/scrape', {
      method: 'POST', headers: { authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ url, formats: ['markdown'] }), signal: AbortSignal.timeout(90_000),
    });
    const j = (await res.json()) as { data?: { markdown?: string; metadata?: { creditsUsed?: number } } };
    const credits = j.data?.metadata?.creditsUsed ?? 0;
    if (credits) await db`insert into firecrawl_ledger (kind, ref, credits) values ('linkedin', ${url}, ${credits})`;
    const f = res.ok ? parseLinkedInMarkdown(j.data?.markdown ?? '') : null;
    if (f) {
      filled++;
    } else empty++;
    const read = db.json({ linkedin: new Date().toISOString(), linkedin_method: f ? 'firecrawl' : 'none' });
    await db`update people set job_title = coalesce(${f?.jobTitle ?? null}, job_title), company = coalesce(${f?.company ?? null}, company), school = coalesce(${f?.school ?? null}, school),
      location = coalesce(location, ${f?.location ?? null}), headline = coalesce(headline, ${f?.headline ?? null}), bio = coalesce(bio, ${f?.bio ?? null}),
      profiles_read = profiles_read || ${read} where id = ${r.id}`;
  } catch (e) {
    if (e instanceof BudgetSpent) { stop = true; log(e.message); } else log('error', r.slug, String(e).slice(0, 120));
  }
})));
log(`filled ${filled}, not found ${empty}; LinkedIn credits so far ${await spent()}`);
await db.end();
