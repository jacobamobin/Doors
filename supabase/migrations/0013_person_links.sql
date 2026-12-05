-- Links people list on their own public profiles (Devpost, GitHub, LinkedIn), the profile fields those pages state, and one small
-- preview image per public post. No profile photos and nothing derived from image content. Safe to re-run.

create table if not exists person_links (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references people(id),
  platform text not null,          -- linkedin | github | x | instagram | tiktok | youtube | site | devpost | other
  handle text,                     -- lower-cased handle or slug, null for a plain site
  url text not null,
  source text not null,            -- the page that lists the link, e.g. devpost.com/jdoe
  created_at timestamptz not null default now(),
  unique (person_id, platform, url)
);
create index if not exists person_links_handle on person_links (platform, handle) where handle is not null;
create index if not exists person_links_person on person_links (person_id);
alter table person_links enable row level security;

alter table people add column if not exists location text;
alter table people add column if not exists bio text;
alter table people add column if not exists skills text[] not null default '{}';
alter table people add column if not exists linkedin text;
alter table people add column if not exists company text;
alter table people add column if not exists job_title text;
alter table people add column if not exists school text;
-- When each public profile was last read ('devpost', 'github', 'linkedin' -> timestamp), so harvests resume.
alter table people add column if not exists profiles_read jsonb not null default '{}';

create table if not exists post_thumbs (
  post_id uuid primary key references event_posts(id) on delete cascade,
  mime text not null,
  bytes bytea not null,
  width int,
  source_url text,
  created_at timestamptz not null default now()
);
alter table post_thumbs enable row level security;
