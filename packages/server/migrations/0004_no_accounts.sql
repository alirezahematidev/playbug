-- Playbug runs on the machine of whoever installed it, and nobody signs in. The machine itself is
-- the owner. Everybody else is the name they gave, so a comment still says who wrote it.
alter table users add column owner boolean not null default false;
update users set owner = true where id = (
  select id from users
  where role = 'admin' and disabled_at is null and password_hash is not null
  order by created_at, id limit 1
);
create unique index users_owner on users (owner) where owner;

alter table users drop column role, drop column password_hash, drop column disabled_at;
drop table invites, auth_sessions, tokens, pairings;

-- One person's own Jira token. Without a sign-in, anybody could have filed as them.
delete from secrets where scope like 'user:%';
delete from settings where key = 'replay_key';
