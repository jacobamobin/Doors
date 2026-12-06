-- Social profiles read through Bright Data (public data only), for people whose handle is in person_links.
-- A person's own posts live in event_posts with no event (author = the person, through post_mentions), so
-- GET /api/people/:id/posts and /api/posts/:id/thumb show them unchanged. Safe to re-run.

alter table event_posts alter column event_id drop not null;
alter table event_posts add column if not exists comment_count int;
alter table event_posts add column if not exists view_count int;

-- Per network: { "instagram": { "status": "ok" | "blocked", "handle", "url", "name", "headline", "bio", "company", "followers",
--   "following", "posts", "reason", "fetchedAt" } }. Only what the scraper returned for a profile tied to the person.
alter table people add column if not exists social jsonb not null default '{}';

-- One row per Bright Data request (billing is per record): what was asked for and how it ended. Never the key.
create table if not exists brightdata_ledger (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  platform text not null,
  url text not null,
  status text not null,           -- ok | blocked | private | failed | timeout
  person_id uuid references people(id),
  process text                    -- worker | collector
);
create index if not exists brightdata_ledger_at on brightdata_ledger (at);
alter table brightdata_ledger enable row level security;
