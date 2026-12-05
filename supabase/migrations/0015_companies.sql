-- Companies in the GTA with an office on the map, and the people we can link to them from their OWN stated current company.
create table if not exists companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  norm_name text not null,                 -- lower-case, punctuation and legal suffixes removed
  domain text,
  lat double precision,
  lng double precision,
  address text,
  area text,
  tags text[] not null default '{}',       -- e.g. {tech,finance,coworking,sponsor}
  source text not null,                    -- profile | sponsor | osm | nominatim
  url text,
  logo_url text,
  employee_count int not null default 0,   -- people we can link
  osm_id text,
  hidden boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists companies_norm_place on companies (norm_name, coalesce(round(lat::numeric, 3), 0), coalesce(round(lng::numeric, 3), 0));
create index if not exists companies_norm on companies (norm_name);
create index if not exists companies_geo on companies (lat, lng) where lat is not null and not hidden;
alter table companies enable row level security;

create table if not exists company_people (
  company_id uuid not null references companies(id),
  person_id uuid not null references people(id),
  title text,
  role text,                               -- recruiter | hiring | founder | engineer | intern | other, from the stated title only
  evidence text not null,                  -- the stated text, e.g. "Software Engineer at Shopify"
  source_url text,
  created_at timestamptz not null default now(),
  primary key (company_id, person_id)
);
create index if not exists company_people_person on company_people (person_id);
alter table company_people enable row level security;

create table if not exists company_sponsors (
  company_id uuid not null references companies(id),
  event_id uuid not null references events(id),
  tier text,
  primary key (company_id, event_id)
);
alter table company_sponsors enable row level security;
