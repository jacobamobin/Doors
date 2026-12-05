-- Description text of an event page, trimmed to 4,000 characters (Meetup, Eventbrite and others).
alter table events add column if not exists description text;
