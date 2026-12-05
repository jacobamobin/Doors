-- StreetPass: opt-in record of who you cross paths with at events. Only people who turned it on are matched, and only with each other.
-- Pings are kept 48 hours (pruned on every ping insert); encounters stay until the person turns "Forget my passes".
-- Also: people.photo_pinned keeps a photo the person chose from being replaced by ingests. Safe to re-run.

create table if not exists streetpass_optin (
  person_id uuid primary key references people(id) on delete cascade,
  session_id uuid references sessions(id) on delete set null,
  enabled boolean not null default false,
  since timestamptz not null default now(),
  demo boolean not null default false
);
alter table streetpass_optin enable row level security;

create table if not exists streetpass_pings (
  id bigserial primary key,
  person_id uuid not null references people(id) on delete cascade,
  lat double precision not null,
  lng double precision not null,
  event_id uuid references events(id) on delete set null,
  at timestamptz not null default now()
);
-- The match on insert reads "pings in the last 5 minutes near here": time first, then a lat/lng box.
create index if not exists streetpass_pings_at on streetpass_pings (at, lat, lng);
create index if not exists streetpass_pings_person on streetpass_pings (person_id, at desc);
alter table streetpass_pings enable row level security;

create table if not exists streetpass_encounters (
  id uuid primary key default gen_random_uuid(),
  a_person uuid not null references people(id) on delete cascade,
  b_person uuid not null references people(id) on delete cascade,
  event_id uuid references events(id) on delete set null,
  place_id uuid references places(id) on delete set null,
  lat double precision,
  lng double precision,
  first_at timestamptz not null,
  last_at timestamptz not null,
  seconds int not null default 0,
  count int not null default 1,
  demo boolean not null default false,
  -- Toronto calendar day of first_at: one row per pair, event and day.
  day date not null,
  check (a_person < b_person)
);
create unique index if not exists streetpass_encounters_pair_day on streetpass_encounters
  (a_person, b_person, coalesce(event_id, '00000000-0000-0000-0000-000000000000'::uuid), day);
create index if not exists streetpass_encounters_a on streetpass_encounters (a_person, last_at desc);
create index if not exists streetpass_encounters_b on streetpass_encounters (b_person, last_at desc);
alter table streetpass_encounters enable row level security;

alter table people add column if not exists photo_pinned boolean not null default false;
