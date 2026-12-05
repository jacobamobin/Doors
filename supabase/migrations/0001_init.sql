-- Rooms schema. Safe to re-run.
-- The server connects as the postgres role. Row level security is on with no
-- policies, so the public Supabase API keys can read and write nothing.

create table if not exists people (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  photo_url text,
  headline text,
  devpost text,
  github text,
  luma_id text,
  x text,
  instagram text,
  email text,
  site text,
  public_role text,
  confidence real not null default 0.5,
  hidden boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists people_devpost on people (lower(devpost)) where devpost is not null;
create unique index if not exists people_github on people (lower(github)) where github is not null;
create unique index if not exists people_luma on people (luma_id) where luma_id is not null;

create table if not exists places (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'place',
  address text,
  lat double precision not null,
  lng double precision not null,
  photo_url text,
  external_id text unique,
  created_at timestamptz not null default now()
);

create table if not exists events (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'other',
  url text not null unique,
  starts_at timestamptz,
  ends_at timestamptz,
  lat double precision,
  lng double precision,
  place_id uuid references places(id),
  created_at timestamptz not null default now()
);

create table if not exists edges (
  id uuid primary key default gen_random_uuid(),
  src_kind text not null,
  src_id uuid not null,
  dst_kind text not null,
  dst_id uuid not null,
  kind text not null,
  evidence text not null,
  source_url text not null,
  confidence real not null default 0.8,
  confirmed boolean not null default false,
  created_at timestamptz not null default now(),
  unique (src_kind, src_id, dst_kind, dst_id, kind, source_url)
);
create index if not exists edges_src on edges (src_id);
create index if not exists edges_dst on edges (dst_id);

create table if not exists sources (
  url text primary key,
  host text not null,
  title text,
  html text,
  markdown text,
  fetched_at timestamptz not null default now(),
  search tsvector generated always as
    (to_tsvector('english', coalesce(title, '') || ' ' || left(coalesce(markdown, ''), 200000))) stored
);
create index if not exists sources_search on sources using gin (search);

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  name_input text not null,
  lat double precision,
  lng double precision,
  person_id uuid references people(id),
  status text not null default 'candidates',
  accepted_terms_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists candidates (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references sessions(id) on delete cascade,
  payload jsonb not null
);

create table if not exists jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  dedupe_key text not null unique,
  payload jsonb not null default '{}',
  status text not null default 'pending',   -- pending | running | done | dead
  attempts int not null default 0,
  locked_at timestamptz,
  finished_at timestamptz,
  result jsonb,
  error text,
  created_at timestamptz not null default now()
);
create index if not exists jobs_pending on jobs (created_at) where status = 'pending';

create table if not exists session_jobs (
  session_id uuid not null references sessions(id) on delete cascade,
  job_id uuid not null references jobs(id) on delete cascade,
  depth int not null default 0,
  primary key (session_id, job_id)
);

create table if not exists session_items (
  seq bigint generated always as identity primary key,
  session_id uuid not null references sessions(id) on delete cascade,
  kind text not null,
  node_id uuid not null,
  added_at timestamptz not null default now(),
  unique (session_id, kind, node_id)
);

create table if not exists agent_events (
  seq bigint generated always as identity primary key,
  session_id uuid not null references sessions(id) on delete cascade,
  at timestamptz not null default now(),
  agent text not null,
  status text not null,          -- running | done | failed
  message text not null,
  url text
);
create index if not exists agent_events_session on agent_events (session_id, seq);

create table if not exists intros (
  token text primary key,
  session_id uuid not null references sessions(id) on delete cascade,
  bridge_person_id uuid not null references people(id),
  target jsonb not null,
  status text not null default 'open',      -- open | yes | no
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['people','places','events','edges','sources','sessions','candidates',
                           'jobs','session_jobs','session_items','agent_events','intros']
  loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;
