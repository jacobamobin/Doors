-- Open points of interest for the GTA (Overture Maps places, CDLA Permissive 2.0; OpenStreetMap offices, ODbL), for the zoomable map layer.
create table if not exists places_poi (
  id text primary key,                     -- overture id, or osm type/id prefixed "osm:"
  name text not null,
  norm_name text not null,
  category text,
  grp text not null,                       -- company | coworking | school | food | venue | other
  address text,
  area text,
  lat double precision not null,
  lng double precision not null,
  website text,
  domain text,
  confidence real,
  source text not null,                    -- overture | osm
  company_id uuid references companies(id),
  rank_score int not null default 0,       -- linked people, sponsor, then confidence: used to pick what to show first
  hidden boolean not null default false
);
create index if not exists places_poi_lat on places_poi (lat) where not hidden;
create index if not exists places_poi_grp_lat on places_poi (grp, lat) where not hidden;
create index if not exists places_poi_norm on places_poi (norm_name);
create index if not exists places_poi_domain on places_poi (domain) where domain is not null;
create index if not exists places_poi_company on places_poi (company_id) where company_id is not null;
alter table places_poi enable row level security;

-- Precomputed cluster counts per grid level (0.1, 0.03, 0.01 degrees) so zoomed-out requests never scan the points.
create table if not exists poi_cells (
  level smallint not null,
  cx int not null,
  cy int not null,
  grp text not null,
  n int not null,
  lat double precision not null,
  lng double precision not null,
  primary key (level, cx, cy, grp)
);
alter table poi_cells enable row level security;
