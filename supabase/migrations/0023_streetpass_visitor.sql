-- StreetPass belongs to the visitor, not to the public person they picked. Many visitors can pick the same public profile, so the
-- setting, pings and passes are keyed by a visitor: 'a:<account id>' when the session is signed in to an account, else 's:<session id>'.
-- people.id stays on each row as who that visitor appears as. Sample (demo) rows keep their person-pair key, with visitor 'demo:<person id>'
-- on opt-ins and no visitor on encounters. Safe to re-run.
-- At the time of writing there are no real pings or real encounters; the 11 opt-in rows are moved to the session that set them (rows with no
-- session are sample rows or orphans and get 'demo:<person id>' when demo, else are dropped).

-- Opt-ins: one row per visitor.
alter table streetpass_optin add column if not exists visitor text;
update streetpass_optin o set visitor = coalesce(
    (select 'a:' || a.account_id from account_sessions a where a.session_id = o.session_id order by a.created_at desc limit 1),
    's:' || o.session_id::text)
  where o.visitor is null and o.session_id is not null and not o.demo;
update streetpass_optin set visitor = 'demo:' || person_id::text where visitor is null and demo;
delete from streetpass_optin where visitor is null;
alter table streetpass_optin alter column visitor set not null;
alter table streetpass_optin drop constraint if exists streetpass_optin_pkey;
alter table streetpass_optin add primary key (visitor);
create index if not exists streetpass_optin_person on streetpass_optin (person_id);

-- Pings: whose phone sent it.
alter table streetpass_pings add column if not exists visitor text;
delete from streetpass_pings where visitor is null;
alter table streetpass_pings alter column visitor set not null;
create index if not exists streetpass_pings_visitor on streetpass_pings (visitor, at desc);

-- Encounters: real ones are between two visitors (a_visitor < b_visitor; a_person is a_visitor's person). Sample ones have no visitor.
alter table streetpass_encounters add column if not exists a_visitor text;
alter table streetpass_encounters add column if not exists b_visitor text;
delete from streetpass_encounters where not demo and a_visitor is null;
alter table streetpass_encounters drop constraint if exists streetpass_encounters_check;
alter table streetpass_encounters drop constraint if exists streetpass_encounters_order;
alter table streetpass_encounters add constraint streetpass_encounters_order check (
  (a_visitor is null and b_visitor is null and demo and a_person < b_person) or (a_visitor is not null and b_visitor is not null and a_visitor < b_visitor));
drop index if exists streetpass_encounters_pair_day;
-- Sample rows: one per person pair, event and day (scripts/streetpass-demo.mts upserts on it with "where demo").
create unique index if not exists streetpass_encounters_demo_pair_day on streetpass_encounters
  (a_person, b_person, coalesce(event_id, '00000000-0000-0000-0000-000000000000'::uuid), day) where demo;
-- Real rows: one per visitor pair, event and day.
create unique index if not exists streetpass_encounters_visitor_pair_day on streetpass_encounters
  (a_visitor, b_visitor, coalesce(event_id, '00000000-0000-0000-0000-000000000000'::uuid), day);
create index if not exists streetpass_encounters_av on streetpass_encounters (a_visitor, last_at desc);
create index if not exists streetpass_encounters_bv on streetpass_encounters (b_visitor, last_at desc);
