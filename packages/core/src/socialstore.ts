// Reads one social profile tied to a person (person_links) through Bright Data and stores what came back: the profile text (sources,
// for the agents), the profile summary (people.social), and the person's own recent posts (event_posts with no event, author mention).
// Identity rule: only URLs already in person_links are read, and the result is attached only to the people whose person_links hold it.
// Never by name or photo. A private or blocked profile stores nothing but its status.
import { sql } from './sql';
import { brightPlatformOf, brightPosts, brightProfile, brightRecentPosts, brightSummary, BrightBudget, brightStats, type BrightResult } from './brightdata';
import { classifyLink } from './profiles';
import { storeProfilePage } from './profilestore';

const summaryPosts = (r: Record<string, unknown>) => r.posts_count ?? r.post_count ?? 0;

export type SocialOutcome = { status: 'ok'; posts: number; people: number; result: BrightResult } | { status: 'blocked' | 'not tied' | 'no budget'; reason: string; result?: BrightResult };

/** Who `url` is tied to (person_links), with the handle and the page that links it. */
async function tiedTo(urls: string[]): Promise<{ person_id: string; handle: string | null; source: string }[]> {
  const rows = await sql()<{ person_id: string; handle: string | null; source: string }[]>`select person_id, handle, source from person_links where url = any(${[...new Set(urls)]}::text[])`;
  return rows.filter((r, i) => rows.findIndex((x) => x.person_id === r.person_id) === i);
}

/** Reads and stores one profile. `budget` (a live run's) is checked and taken here; the process cap and pacing are brightProfile's. */
export async function readSocialProfile(rawUrl: string, o: { budget?: BrightBudget; process?: string } = {}): Promise<SocialOutcome> {
  const url = classifyLink(rawUrl)?.url ?? rawUrl;
  const platform = brightPlatformOf(url);
  if (!platform) return { status: 'blocked', reason: 'not a profile Bright Data serves' };
  const people = await tiedTo([url, rawUrl]);
  if (!people.length) return { status: 'not tied', reason: 'not in person_links: never read' };
  const b = o.budget ?? new BrightBudget();
  if (!b.can()) return { status: 'no budget', reason: 'Bright Data budget used' };
  b.take();
  const before = { ...brightStats };
  const r = await brightProfile(url);
  const db = sql();
  const st = r.status === 'ok' ? 'ok' : /private/.test(r.reason) ? 'private' : brightStats.timeouts > before.timeouts ? 'timeout' : brightStats.failed > before.failed ? 'failed' : 'blocked';
  await db`insert into brightdata_ledger (platform, url, status, person_id, process) values (${platform}, ${url}, ${st}, ${people[0].person_id}, ${o.process ?? null})`.catch(() => null);
  const at = new Date().toISOString();
  if (r.status !== 'ok') {
    // Blocked or private: the status only (an earlier good read is kept).
    for (const p of people) await db`update people set social = coalesce(social, '{}'::jsonb) || jsonb_build_object(${platform}::text, ${db.json({ status: 'blocked', handle: p.handle, url, reason: r.reason.slice(0, 120), fetchedAt: at } as never)}::jsonb)
      where id = ${p.person_id} and coalesce(social->${platform}->>'status', '') <> 'ok'`.catch(() => null);
    return { status: 'blocked', reason: r.reason, result: r };
  }
  await storeProfilePage(r.page, r.page.title);
  const summary: Record<string, unknown> = { status: 'ok', url, ...brightSummary(platform, r.row), fetchedAt: at };
  let posts = brightPosts(platform, r.row);
  // No posts on the profile record (X often, Instagram sometimes): one posts request for the latest few, within the same budget.
  if (!posts.length && (platform === 'x' || platform === 'instagram') && b.can() && (Number(summaryPosts(r.row)) > 0)) { b.take();
    const got = await brightRecentPosts(url);
    posts = got ?? [];
    await db`insert into brightdata_ledger (platform, url, status, person_id, process) values (${platform + '_posts'}, ${url}, ${got ? 'ok' : 'failed'}, ${people[0].person_id}, ${o.process ?? null})`.catch(() => null);
  }
  for (const p of people) {
    await db`update people set social = coalesce(social, '{}'::jsonb) || jsonb_build_object(${platform}::text, ${db.json({ ...summary, handle: p.handle } as never)}::jsonb),
      profiles_read = coalesce(profiles_read, '{}'::jsonb) || jsonb_build_object(${platform}::text, ${at}::text) where id = ${p.person_id}`.catch(() => null);
  }
  let stored = 0;
  const author = people[0];
  for (const x of posts) {
    const [row] = await db`insert into event_posts (event_id, platform, url, author_handle, author_name, caption, caption_full, posted_at, kind, thumb_url, person_id, like_count, comment_count, view_count,
        source, post_key, enrich_status, enriched_at, verdict)
      values (null, ${platform}, ${x.url}, ${author.handle}, ${(summary.name as string | null) ?? null}, ${(x.text ?? '').slice(0, 280) || null}, ${x.text}, ${x.postedAt}, ${x.kind}, ${x.mediaUrl},
        ${people.length === 1 ? author.person_id : null}, ${x.likes}, ${x.comments}, ${x.views}, 'brightdata', ${x.url.replace(/[?#].*$/, '').replace(/\/$/, '').toLowerCase()}, 'ok', now(), 'keep')
      on conflict (url) do update set caption_full = coalesce(excluded.caption_full, event_posts.caption_full), like_count = coalesce(excluded.like_count, event_posts.like_count),
        comment_count = coalesce(excluded.comment_count, event_posts.comment_count), view_count = coalesce(excluded.view_count, event_posts.view_count),
        thumb_url = coalesce(excluded.thumb_url, event_posts.thumb_url), enriched_at = now()
      returning id`.catch(() => [] as never[]);
    if (!row) continue;
    stored++;
    for (const p of people) await db`insert into post_mentions (post_id, handle, platform, kind, person_id, confidence, evidence)
      values (${row.id}, ${p.handle ?? url}, ${platform}, 'author', ${p.person_id}, 1, ${`profile ${url} (linked from ${p.source})`}) on conflict do nothing`.catch(() => null);
  }
  return { status: 'ok', posts: stored, people: people.length, result: r };
}

/** Bright Data requests made in all processes (the ledger), for /api/stats/world. Null when the ledger table is not there yet. */
export async function brightRequestsAllTime(): Promise<number | null> {
  const [r] = await sql()`select count(*)::int as n from brightdata_ledger`.catch(() => [null] as never[]);
  return r ? (r.n as number) : null;
}

export interface SocialLink { person_id: string; url: string; platform: string; tier: number }
/**
 * The next social profiles to read in the background (person_links only), never tried before: viewers first (people picked in a session),
 * then people they know (a teammate tie), then HackAI Toronto attendees and hosts, then one hop out from those, then the rest.
 * Throws when migration 0022 (brightdata_ledger) is not applied.
 */
export async function socialBacklog(limit = 30): Promise<SocialLink[]> {
  const rows = await sql()<SocialLink[]>`
    with viewers as (select distinct person_id as id from sessions where person_id is not null and created_at > now() - interval '30 days'),
    known as (select case when e.src_id = v.id then e.dst_id else e.src_id end as id from edges e join viewers v on v.id in (e.src_id, e.dst_id)
      where e.kind = 'teammate' and not e.hidden),
    hack as (select e.src_id as id from edges e join events ev on ev.id = e.dst_id
      where e.dst_kind = 'event' and not e.hidden and (ev.name ilike 'hackai toronto%' or ev.merged_into in (select id from events where name ilike 'hackai toronto%'))),
    hop as (select case when e.src_id = h.id then e.dst_id else e.src_id end as id from edges e join hack h on h.id in (e.src_id, e.dst_id)
      where e.kind = 'teammate' and not e.hidden)
    select l.person_id, l.url, l.platform,
      case when l.person_id in (select id from viewers) then 0 when l.person_id in (select id from known) then 1
        when l.person_id in (select id from hack) then 2 when l.person_id in (select id from hop) then 3 else 4 end as tier
    from person_links l join people p on p.id = l.person_id and not p.hidden
    where l.platform in ('instagram', 'x', 'twitter', 'linkedin', 'tiktok')
      and to_jsonb(p)->'social'->(case when l.platform = 'twitter' then 'x' else l.platform end) is null
      and not exists (select 1 from brightdata_ledger b where b.url = l.url and b.at > now() - interval '14 days')
    order by tier, l.created_at limit ${limit * 3}`;
  return rows.filter((r) => brightPlatformOf(r.url)).slice(0, limit);
}

/** How many people have a linked handle per network, and how many of them were read (ok) or blocked. For the collector status. */
export async function socialCoverage(): Promise<Record<string, { linked: number; ok: number; blocked: number }>> {
  const rows = await sql()<{ net: string; linked: number; ok: number; blocked: number }[]>`
    select case when l.platform = 'twitter' then 'x' else l.platform end as net, count(distinct l.person_id)::int as linked,
      count(distinct l.person_id) filter (where to_jsonb(p)->'social'->(case when l.platform = 'twitter' then 'x' else l.platform end)->>'status' = 'ok')::int as ok,
      count(distinct l.person_id) filter (where to_jsonb(p)->'social'->(case when l.platform = 'twitter' then 'x' else l.platform end)->>'status' = 'blocked')::int as blocked
    from person_links l join people p on p.id = l.person_id where l.platform in ('instagram', 'x', 'twitter', 'linkedin', 'tiktok') group by 1`;
  return Object.fromEntries(rows.map((r) => [r.net, { linked: r.linked, ok: r.ok, blocked: r.blocked }]));
}
