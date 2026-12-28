-- Times are epoch milliseconds, the unit a capsule carries on the wire.

-- Substring search over recorded traffic. Trusted since Postgres 13: the database's
-- owner can create it without being a superuser.
create extension if not exists pg_trgm;

-- ── people ──────────────────────────────────────────────────────────────────

create table users (
  id text primary key,
  username text not null,
  name text not null,
  role text not null check (role in ('admin', 'member', 'viewer')),
  -- Null until an invite is accepted by nobody else: an imported reporter has none.
  password_hash text,
  jira_username text,
  prefs jsonb not null default '{}',
  created_at bigint not null,
  disabled_at bigint
);
create unique index users_username on users (lower(username));

-- One link, one use: a new person, or (with user_id) a new password for an old one.
create table invites (
  id text primary key,
  token_hash text not null unique,
  role text not null check (role in ('admin', 'member', 'viewer')),
  name text not null default '',
  user_id text references users (id) on delete cascade,
  created_by text references users (id) on delete set null,
  created_at bigint not null,
  expires_at bigint not null,
  used_at bigint
);

create table auth_sessions (
  token_hash text primary key,
  user_id text not null references users (id) on delete cascade,
  created_at bigint not null,
  expires_at bigint not null,
  seen_at bigint not null,
  user_agent text not null default ''
);
create index auth_sessions_user on auth_sessions (user_id);

-- Everything that is not a browser session: an installed extension, or a script.
create table tokens (
  id text primary key,
  kind text not null check (kind in ('device', 'api')),
  user_id text not null references users (id) on delete cascade,
  name text not null default '',
  token_hash text not null unique,
  created_at bigint not null,
  seen_at bigint
);
create index tokens_user on tokens (user_id);

create table pairings (
  code text primary key,
  secret_hash text not null unique,
  name text not null default '',
  user_id text references users (id) on delete cascade,
  expires_at bigint not null
);

-- ── projects ────────────────────────────────────────────────────────────────

create table projects (
  id text primary key,
  key text not null unique,
  name text not null,
  config jsonb not null default '{}',
  created_at bigint not null
);

create table project_sites (
  id text primary key,
  project_id text not null references projects (id) on delete cascade,
  pattern text not null unique,
  environment text not null check (environment in ('production', 'staging', 'dev', 'local')),
  position integer not null default 0
);
create index project_sites_project on project_sites (project_id);

-- Not a secret: it sits in a page's script tag, and can only upload.
create table ingest_keys (
  key text primary key,
  project_id text not null references projects (id) on delete cascade,
  created_at bigint not null
);

create table access_requests (
  id text primary key,
  user_id text not null references users (id) on delete cascade,
  host text not null,
  note text not null default '',
  created_at bigint not null,
  resolved_at bigint,
  unique (user_id, host)
);

-- ── sessions ────────────────────────────────────────────────────────────────

create table capsules (
  id text primary key,
  project_id text references projects (id) on delete restrict,
  deployment text check (deployment in ('production', 'staging', 'dev', 'local')),
  reporter_id text references users (id) on delete set null,
  assignee_id text references users (id) on delete set null,
  created_at bigint not null,
  received_at bigint not null,
  title text not null,
  note text not null default '',
  reporter text not null default '',
  severity text not null default 'major',
  status text not null default 'open',
  tags jsonb not null default '[]',
  route text not null default '',
  build text,
  error_count integer not null default 0,
  failed_requests integer not null default 0,
  duration_ms bigint not null default 0,
  redacted jsonb not null default '[]',
  environment jsonb not null default '{}',
  -- What QA wrote and pointed at: steps, expected, actual, area, the culprit.
  report jsonb not null default '{}',
  counts jsonb not null default '{}',
  jira jsonb,
  signature text,
  -- Another session this one was merged into.
  duplicate_of text references capsules (id) on delete set null,
  -- The heavy half lives in object storage. Written there first, so a row always
  -- points at something.
  blob_key text not null,
  blob_bytes bigint not null
);
create index capsules_created_at on capsules (created_at desc, id);
create index capsules_project on capsules (project_id, created_at desc);
create index capsules_status on capsules (status);
create index capsules_assignee on capsules (assignee_id) where assignee_id is not null;
create index capsules_signature on capsules (signature) where signature is not null;
create index capsules_jira_key on capsules ((jira ->> 'key')) where jira is not null;
create index capsules_blob_key on capsules (blob_key);
create index capsules_duplicate_of on capsules (duplicate_of) where duplicate_of is not null;

-- What was recorded, one line per request or console error, so "every session where
-- /api/checkout returned 500" is a query and not a download of every recording.
create table traffic (
  capsule_id text not null references capsules (id) on delete cascade,
  kind text not null check (kind in ('request', 'console')),
  method text,
  path text,
  status integer,
  failed boolean not null default false,
  text text not null
);
create index traffic_capsule on traffic (capsule_id);
create index traffic_text on traffic using gin (text gin_trgm_ops);
create index traffic_failed on traffic (path, status) where failed;

create table comments (
  id bigint generated always as identity primary key,
  capsule_id text not null references capsules (id) on delete cascade,
  user_id text references users (id) on delete set null,
  author text not null default '',
  body text not null,
  created_at bigint not null
);
create index comments_capsule on comments (capsule_id, created_at);

-- Links that open one recording with no account. The token itself is signed, not stored.
create table replay_links (
  id text primary key,
  capsule_id text not null references capsules (id) on delete cascade,
  created_by text references users (id) on delete set null,
  created_at bigint not null,
  expires_at bigint not null,
  revoked_at bigint
);
create index replay_links_capsule on replay_links (capsule_id);

-- ── what happened, and who should know ──────────────────────────────────────

create table activity (
  id bigint generated always as identity primary key,
  at bigint not null,
  user_id text references users (id) on delete set null,
  -- Kept beside the id, so history still reads after somebody is gone.
  actor text not null default '',
  kind text not null,
  capsule_id text references capsules (id) on delete cascade,
  project_id text references projects (id) on delete set null,
  data jsonb not null default '{}'
);
create index activity_capsule on activity (capsule_id, at) where capsule_id is not null;
create index activity_kind on activity (kind, at);

create table notifications (
  id bigint generated always as identity primary key,
  user_id text not null references users (id) on delete cascade,
  kind text not null,
  capsule_id text references capsules (id) on delete cascade,
  text text not null,
  created_at bigint not null,
  read_at bigint
);
create index notifications_user on notifications (user_id, created_at desc);

create table saved_views (
  id text primary key,
  user_id text not null references users (id) on delete cascade,
  name text not null,
  query text not null,
  shared boolean not null default false,
  created_at bigint not null
);

-- ── integrations and settings ───────────────────────────────────────────────

-- Tickets waiting to be filed. A row leaves when Jira has answered with a key.
create table jira_outbox (
  capsule_id text primary key references capsules (id) on delete cascade,
  user_id text references users (id) on delete set null,
  choices jsonb not null default '{}',
  attempts integer not null default 0,
  next_at bigint not null,
  error text,
  created_at bigint not null
);

-- Sealed with KOALA_SECRET_KEY. `host` is where the secret may be sent, in the clear,
-- so a changed address can be refused without opening it.
create table secrets (
  scope text not null,
  name text not null,
  host text not null default '',
  sealed text not null,
  updated_at bigint not null,
  primary key (scope, name)
);

create table test_accounts (
  id text primary key,
  project_id text not null references projects (id) on delete cascade,
  name text not null,
  note text not null default '',
  pattern text not null,
  environment text not null check (environment in ('staging', 'dev', 'local')),
  created_by text references users (id) on delete set null,
  created_at bigint not null
);

create table settings (
  key text primary key,
  value jsonb not null
);
