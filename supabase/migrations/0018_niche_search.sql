-- Niche search over hackathon projects: one lower-cased text per project with a trigram index, so a word-boundary regex over 23k projects stays fast.
create extension if not exists pg_trgm;
create or replace function projects_text(name text, tagline text, built_with text[]) returns text language sql immutable as
  $$ select lower(coalesce(name, '') || ' ' || coalesce(tagline, '') || ' ' || coalesce(array_to_string(built_with, ' '), '')) $$;
create index if not exists projects_text_trgm on projects using gin (projects_text(name, tagline, built_with) gin_trgm_ops);
create index if not exists people_text_trgm on people using gin ((lower(coalesce(headline, '') || ' ' || coalesce(job_title, ''))) gin_trgm_ops) where not hidden;
