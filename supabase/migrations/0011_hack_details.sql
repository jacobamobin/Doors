-- Deep hackathon data: sponsors, prize tracks, judges and stated venue live in events.event_details (JSON); projects and their teams are tables.
alter table events add column if not exists event_details jsonb;
create table if not exists projects (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id),
  slug text not null,
  name text not null,
  tagline text,
  url text not null,
  built_with text[] not null default '{}',
  links jsonb not null default '[]',
  prizes text[] not null default '{}',
  winner boolean not null default false,
  thumb_url text,
  created_at timestamptz not null default now(),
  unique (event_id, slug)
);
create index if not exists projects_event on projects (event_id);
create index if not exists projects_built_with on projects using gin (built_with);
create table if not exists project_members (
  project_id uuid not null references projects(id),
  person_id uuid not null references people(id),
  primary key (project_id, person_id)
);
create index if not exists project_members_person on project_members (person_id);
