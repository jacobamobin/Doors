-- Re-runnable. Every person records the page they were first found on.
alter table people add column if not exists source_url text;
