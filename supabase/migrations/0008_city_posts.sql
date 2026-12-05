-- City layer: Toronto-area tech events stored as ordinary events with a marker, and public posts about events.
alter table events add column if not exists city boolean not null default false;
alter table events add column if not exists tags text[] not null default '{}';
alter table events add column if not exists attendee_count int;
alter table events add column if not exists hosts jsonb not null default '[]';
alter table events add column if not exists source text;
alter table events add column if not exists place_name text;
alter table events add column if not exists calendar_id text;
alter table events add column if not exists post_count int not null default 0;
create index if not exists events_city_starts on events (starts_at) where city;

create table if not exists event_posts (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id),
  platform text not null,
  url text not null unique,
  author_handle text,
  author_name text,
  caption text,
  posted_at timestamptz,
  kind text not null default 'post',
  thumb_url text,
  person_id uuid references people(id),
  created_at timestamptz not null default now()
);
create index if not exists event_posts_event on event_posts (event_id, posted_at desc);
alter table event_posts enable row level security;
