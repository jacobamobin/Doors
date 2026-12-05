-- Precomputed niche search: who has evidence in each niche (people with a project at a GTA in-person hackathon, or a niche headline/title), ranked, plus per-niche counts and top projects.
create table if not exists niche_people (
  niche text not null,
  person_id uuid not null references people(id),
  score int not null,
  projects int not null,
  wins int not null,
  headline_hit boolean not null default false,
  gta boolean not null default false,
  latest_year int,
  stated text,
  evidence jsonb not null default '[]',
  primary key (niche, person_id)
);
create index if not exists niche_people_rank on niche_people (niche, gta desc, score desc);
create table if not exists niche_meta (
  niche text primary key,
  people int not null,
  gta_people int not null,
  since_year int,
  projects jsonb not null default '[]',
  computed_at timestamptz not null default now()
);
