-- Re-runnable. Soft merges: the losing row points at the surviving row and is never returned.
alter table events add column if not exists merged_into uuid references events(id);
alter table places add column if not exists merged_into uuid references places(id);
