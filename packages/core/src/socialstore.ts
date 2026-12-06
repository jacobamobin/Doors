// Reads one social profile tied to a person (person_links) through Bright Data and stores what came back: the profile text (sources,
// for the agents), the profile summary (people.social), and the person's own recent posts (event_posts with no event, author mention).
// Identity rule: only URLs already in person_links are read, and the result is attached only to the people whose person_links hold it.
// Never by name or photo. A private or blocked profile stores nothing but its status.
import { sql } from './sql';
import { brightPlatformOf, brightPosts, brightProfile, brightSummary, BrightBudget, brightStats, type BrightResult } from './brightdata';
import { classifyLink } from './profiles';
import { storeProfilePage } from './profilestore';

export type SocialOutcome = { status: 'ok'; posts: number; people: number; result: BrightResult } | { status: 'blocked' | 'not tied' | 'no budget'; reason: string; result?: BrightResult };

/** Who `url` is tied to (person_links), with the handle and the page that links it. */
async function tiedTo(url: string): Promise<{ person_id: string; handle: string | null; source: string }[]> {
  return sql()<{ person_id: string; handle: string | null; source: string }[]>`select person_id, handle, source from person_links where url = ${url}`;
}

/** Reads and stores one profile. `budget` (a live run's) is checked and taken here; the process cap and pacing are brightProfile's. */
export async function readSocialProfile(rawUrl: string, o: { budget?: BrightBudget; process?: string } = {}): Promise<SocialOutcome> {
  const url = classifyLink(rawUrl)?.url ?? rawUrl;
  const platform = brightPlatformOf(url);
  if (!platform) return { status: 'blocked', reason: 'not a profile Bright Data serves' };
  const people = await tiedTo(url);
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
  const summary = { status: 'ok', url, ...brightSummary(platform, r.row), fetchedAt: at };
  const posts = brightPosts(platform, r.row);
  for (const p of people) {
    await db`update people set social = coalesce(social, '{}'::jsonb) || jsonb_build_object(${platform}::text, ${db.json({ ...summary, handle: p.handle } as never)}::jsonb),
      profiles_read = coalesce(profiles_read, '{}'::jsonb) || jsonb_build_object(${platform}::text, ${at}::text) where id = ${p.person_id}`.catch(() => null);
  }
  let stored = 0;
  const author = people[0];
  for (const x of posts) {
    const [row] = await db`insert into event_posts (event_id, platform, url, author_handle, author_name, caption, caption_full, posted_at, kind, thumb_url, person_id, like_count, comment_count, view_count,
        source, post_key, enrich_status, enriched_at, verdict)
      values (null, ${platform}, ${x.url}, ${author.handle}, ${summary.name ?? null}, ${(x.text ?? '').slice(0, 280) || null}, ${x.text}, ${x.postedAt}, ${x.kind}, ${x.mediaUrl},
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
