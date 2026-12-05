-- Social posts: enrichment from public embeds, who is in a post (by handle only), and each event's official accounts.
-- Text and tags only: nothing here stores media, profile photos or anything derived from faces. Safe to re-run.

alter table event_posts add column if not exists caption_full text;
alter table event_posts add column if not exists hashtags text[] not null default '{}';
alter table event_posts add column if not exists like_count int;
alter table event_posts add column if not exists comment_count int;
alter table event_posts add column if not exists enriched_at timestamptz;
-- 'ok' | 'gone' (removed or private) | 'blocked' | 'error'; attempts never exceed 3 (one try and at most two retries).
alter table event_posts add column if not exists enrich_status text;
alter table event_posts add column if not exists enrich_attempts int not null default 0;
-- Relevance verdict for posts found by scripts/posts-discover.mts: 'keep' | 'earlier' | 'drop'; null for rows that predate it.
alter table event_posts add column if not exists verdict text;
-- One key per post across URL spellings (Instagram shortcode, else the normalised URL).
alter table event_posts add column if not exists post_key text;
alter table event_posts add column if not exists source text;
create index if not exists event_posts_key on event_posts (post_key);
create index if not exists event_posts_enrich on event_posts (enriched_at nulls first) where enrich_status is null;

create table if not exists post_mentions (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references event_posts(id) on delete cascade,
  handle text not null,
  platform text not null,
  kind text not null check (kind in ('author', 'mention', 'collab', 'tag')),
  person_id uuid references people(id),
  org_event_id uuid references events(id),
  confidence real,
  evidence text,
  created_at timestamptz not null default now(),
  unique (post_id, handle, kind)
);
create index if not exists post_mentions_person on post_mentions (person_id) where person_id is not null;
create index if not exists post_mentions_handle on post_mentions (platform, handle);
alter table post_mentions enable row level security;

create table if not exists event_accounts (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id),
  platform text not null,
  handle text not null,
  url text,
  source text not null,
  created_at timestamptz not null default now(),
  unique (event_id, platform, handle)
);
create index if not exists event_accounts_handle on event_accounts (platform, handle);
alter table event_accounts enable row level security;

-- Every hosted search is cached (the same query is never paid for twice) and every hosted credit is counted.
create table if not exists search_cache (
  query text primary key,
  results jsonb not null,
  fetched_at timestamptz not null default now()
);
alter table search_cache enable row level security;
create table if not exists firecrawl_ledger (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null,
  ref text not null,
  credits int not null
);
alter table firecrawl_ledger enable row level security;
