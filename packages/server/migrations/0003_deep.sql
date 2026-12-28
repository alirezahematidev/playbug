-- A replay link that walks itself through the recorded steps, or that runs them once for
-- every way an answer can go wrong. What a page saw comes back and is kept beside the link.
alter table replay_links add column mode text not null default 'open' check (mode in ('open', 'walk', 'storm'));

create table replay_results (
  link_id text not null references replay_links (id) on delete cascade,
  -- Which run of a storm. A walk is run 0, and walking again replaces it.
  run integer not null default 0,
  at bigint not null,
  origin text not null default '',
  seen jsonb not null,
  primary key (link_id, run)
);

-- What every API answers with, learned from the sessions people record. Names and types
-- only: no value from an answer is ever written here.
create table shapes (
  project_id text not null references projects (id) on delete cascade,
  endpoint text not null,
  path text not null,
  -- `any` counts the sessions that had the field at all, whatever it was.
  type text not null,
  sessions integer not null,
  -- Not a reference: what was learned outlives the session it was learned from.
  first_id text not null,
  first_at bigint not null,
  first_build text,
  -- How many sessions had this endpoint when this was first and last seen, itself included.
  first_nth integer not null,
  last_nth integer not null,
  last_at bigint not null,
  primary key (project_id, endpoint, path, type)
);

-- A session teaches once, however many times it is sent.
alter table capsules add column learned boolean not null default false;
create index capsules_unlearned on capsules (created_at) where not learned;
