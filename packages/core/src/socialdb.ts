// Reads over public posts: an event's posts (all, by its organisers, or by people), a person's posts, and who posts most from an event.
// A post is tied to a person only through post_mentions rows at MIN_CONFIDENCE or above, and never to a hidden person.
import { sql } from './sql';
import { normalizePostUrl, dedupePosts } from './posts';
import { MIN_CONFIDENCE } from './types';
import type { EventPost } from './blocks';

export type PostsBy = 'all' | 'organisers' | 'people';
type Row = {
  id: string; url: string; platform: string; author_handle: string | null; author_name: string | null; caption: string | null; caption_full: string | null;
  posted_at: Date | null; kind: string; person_id: string | null; hashtags: string[] | null; thumb_url: string | null; like_count: number | null;
  event_id: string | null; event_name: string | null; has_thumb?: boolean;
};

/** Mentions per post, with the linked person when the link is strong enough and the person is not hidden. */
async function mentionsOf(postIds: string[]): Promise<Map<string, { handle: string; personId: string | null; name: string | null; kind: string }[]>> {
  const out = new Map<string, { handle: string; personId: string | null; name: string | null; kind: string }[]>();
  if (!postIds.length) return out;
  const rows = await sql()<{ post_id: string; handle: string; kind: string; person_id: string | null; name: string | null }[]>`
    select m.post_id, m.handle, m.kind, p.id as person_id, p.name from post_mentions m
    left join people p on p.id = m.person_id and not p.hidden and m.confidence >= ${MIN_CONFIDENCE}
    where m.post_id = any(${postIds}::uuid[]) order by (m.kind = 'author') desc, m.created_at`;
  for (const r of rows) {
    const list = out.get(r.post_id) ?? [];
    if (!list.some((x) => x.handle === r.handle)) list.push({ handle: r.handle, personId: r.person_id, name: r.name, kind: r.kind });
    out.set(r.post_id, list);
  }
  return out;
}

async function dress(rows: Row[], limit: number, withEvent: boolean): Promise<EventPost[]> {
  const kept = dedupePosts(rows.map((r) => ({ ...r, author: r.author_handle ?? r.author_name, caption: r.caption_full ?? r.caption }))).keep.slice(0, limit);
  const ms = await mentionsOf(kept.map((r) => r.id));
  return kept.map((r) => {
    const m = ms.get(r.id) ?? [];
    const authorPerson = m.find((x) => x.kind === 'author' && x.personId)?.personId ?? null;
    return {
      url: r.url, embedUrl: normalizePostUrl(r.url)?.embedUrl ?? null, platform: r.platform as EventPost['platform'], author: r.author_name ?? r.author_handle,
      personId: authorPerson ?? r.person_id, caption: (r.caption_full ?? r.caption)?.slice(0, 1200) ?? null,
      postedAt: r.posted_at ? new Date(r.posted_at).toISOString() : null, kind: r.kind as EventPost['kind'],
      mentions: m.map(({ handle, personId, name }) => ({ handle, personId, name })), hashtags: r.hashtags ?? [], thumbUrl: r.has_thumb ? `/api/posts/${r.id}/thumb` : null, likeCount: r.like_count ?? null,
      ...(withEvent && r.event_id ? { eventId: r.event_id, eventName: r.event_name ?? undefined } : {}),
    };
  });
}

/**
 * Public posts about one event (and the rows merged into it), newest first. `by: 'organisers'` keeps posts from the event's own accounts
 * (event_accounts) and its hosts; `by: 'people'` keeps everyone else's.
 */
export async function listEventPosts(eventId: string, o: { limit?: number; by?: PostsBy } = {}): Promise<EventPost[]> {
  const limit = Math.min(Math.max(o.limit ?? 30, 1), 30), by = o.by ?? 'all';
  const rows = await sql()<Row[]>`
    with root as (select coalesce((select merged_into from events where id = ${eventId}), ${eventId}::uuid) as id),
    evs as (select id from events where id = (select id from root) or merged_into = (select id from root)),
    org as (select distinct handle from event_accounts where event_id in (select id from evs)
      union select distinct lower(regexp_replace(p.instagram, '^.*instagram\\.com/|^@|/.*$', '', 'g')) from edges e join people p on p.id = e.src_id
        where e.kind = 'hosted' and e.dst_id in (select id from evs) and p.instagram is not null and not e.hidden)
    select p.id, p.url, p.platform, p.author_handle, p.author_name, p.caption, p.caption_full, p.posted_at, p.kind, p.person_id, p.hashtags, p.thumb_url, p.like_count, exists (select 1 from post_thumbs t where t.post_id = p.id) as has_thumb,
      p.event_id, e.name as event_name
    from event_posts p join events e on e.id = p.event_id
    where not p.hidden and p.event_id in (select id from evs)
      and (${by} = 'all' or (${by} = 'organisers') = (lower(coalesce(p.author_handle, '')) in (select handle from org)))
    order by p.posted_at desc nulls last, p.created_at desc limit ${limit * 3}`;
  return dress(rows, limit, false);
}

/** Posts a person authored, collaborated on, is tagged in or is mentioned in (linked at MIN_CONFIDENCE or above), newest first, with the event. */
export async function listPersonPosts(personId: string, o: { limit?: number; kinds?: ('author' | 'mention' | 'collab' | 'tag')[] } = {}): Promise<(EventPost & { eventId?: string; eventName?: string })[] | null> {
  const db = sql();
  const [person] = await db`select id from people where id = ${personId} and not hidden`;
  if (!person) return null;
  const limit = Math.min(Math.max(o.limit ?? 30, 1), 60), kinds = o.kinds ?? ['author', 'collab', 'tag', 'mention'];
  const rows = await db<Row[]>`
    select p.id, p.url, p.platform, p.author_handle, p.author_name, p.caption, p.caption_full, p.posted_at, p.kind, p.person_id, p.hashtags, p.thumb_url, p.like_count, exists (select 1 from post_thumbs t where t.post_id = p.id) as has_thumb,
      coalesce(e.merged_into, e.id) as event_id, coalesce(w.name, e.name) as event_name
    from event_posts p left join events e on e.id = p.event_id left join events w on w.id = e.merged_into
    where not p.hidden and p.id in (select post_id from post_mentions where person_id = ${personId} and confidence >= ${MIN_CONFIDENCE} and kind = any(${kinds}::text[]))
    order by p.posted_at desc nulls last, p.created_at desc limit ${limit * 2}`;
  return (await dress(rows, limit, true)) as (EventPost & { eventId?: string; eventName?: string })[];
}

export interface Poster { handle: string; platform: string; personId: string | null; name: string | null; posts: number; organiser: boolean }
/** Who posts most about an event: authors of its visible posts by number of posts, organiser accounts marked. */
export async function topPosters(eventId: string, limit = 10): Promise<Poster[]> {
  const rows = await sql()<{ handle: string; platform: string; posts: number; person_id: string | null; name: string | null; organiser: boolean }[]>`
    with root as (select coalesce((select merged_into from events where id = ${eventId}), ${eventId}::uuid) as id),
    evs as (select id from events where id = (select id from root) or merged_into = (select id from root)),
    posts as (select id, platform, lower(author_handle) as handle from event_posts where not hidden and author_handle is not null and event_id in (select id from evs)),
    agg as (select handle, platform, count(distinct id)::int as posts, array_agg(id) as ids from posts group by handle, platform)
    select a.handle, a.platform, a.posts, l.person_id, l.name,
      exists (select 1 from event_accounts x where x.event_id in (select id from evs) and x.handle = a.handle) as organiser
    from agg a left join lateral (select pe.id as person_id, pe.name from post_mentions m join people pe on pe.id = m.person_id and not pe.hidden
      where m.post_id = any(a.ids) and m.kind = 'author' and m.confidence >= ${MIN_CONFIDENCE} limit 1) l on true
    order by a.posts desc, a.handle limit ${limit}`;
  return rows.map((r) => ({ handle: r.handle, platform: r.platform, personId: r.person_id, name: r.name, posts: r.posts, organiser: r.organiser }));
}

/** A visible person by a loose name, preferring the one with linked posts. Null when nobody, or several equally likely, match. */
export async function findPostingPerson(phrase: string): Promise<{ id: string; name: string } | null> {
  const want = phrase.toLowerCase().split(/[^\p{L}\p{N}._]+/u).filter((w) => w.length > 1);
  if (!want.length) return null;
  const rows = await sql()<{ id: string; name: string; n: number }[]>`
    select p.id, p.name, (select count(*) from post_mentions m where m.person_id = p.id and m.confidence >= ${MIN_CONFIDENCE})::int as n
    from people p where not p.hidden and p.confidence >= ${MIN_CONFIDENCE}
      and (${want.join(' ')} in (lower(p.devpost), lower(p.github), lower(regexp_replace(coalesce(p.instagram, ''), '^@', '')), lower(regexp_replace(coalesce(p.x, ''), '^@', '')))
        or lower(p.name) like ${'%' + want.join('%') + '%'})
    order by n desc, length(p.name) limit 3`;
  if (!rows.length) return null;
  if (rows.length > 1 && rows[0].n === 0) return null;
  if (rows.length > 1 && rows[1].n === rows[0].n) return null;
  return { id: rows[0].id, name: rows[0].name };
}
