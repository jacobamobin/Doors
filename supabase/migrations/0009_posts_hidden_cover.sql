alter table event_posts add column if not exists hidden boolean not null default false;
alter table events add column if not exists cover_url text;
