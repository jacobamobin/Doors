alter table session_jobs add column if not exists delivering boolean not null default false;
