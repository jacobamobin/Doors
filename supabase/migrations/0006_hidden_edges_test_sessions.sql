alter table edges add column if not exists hidden boolean not null default false;
alter table sessions add column if not exists test boolean not null default false;
