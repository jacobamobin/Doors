-- Accounts: an email (normalised, unique) tied to the person a user picked. No password, no email sending, no third-party auth.
-- The email is never returned in full by any API, never logged, and never sent to a model or written to agent events.
create table if not exists accounts (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  person_id uuid references people(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table accounts enable row level security;

create table if not exists account_sessions (
  account_id uuid not null references accounts(id) on delete cascade,
  session_id uuid not null references sessions(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (account_id, session_id)
);
create index if not exists account_sessions_session on account_sessions (session_id);
alter table account_sessions enable row level security;
