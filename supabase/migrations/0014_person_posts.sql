-- A person's own public posts (found from the LinkedIn / X / Instagram profile they link on their own pages) need not be about an event:
-- such a post keeps event_id null, shows on the person's Posts strip, and adds no presence edge. Safe to re-run.
alter table event_posts alter column event_id drop not null;
