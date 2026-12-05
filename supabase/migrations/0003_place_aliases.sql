-- Re-runnable. Companies and venues can be found by other names ("Stan", "Stan HQ").
alter table places add column if not exists aliases text[] not null default '{}';
