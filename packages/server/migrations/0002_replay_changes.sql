-- A replay with some of its answers edited: "what if the API had said this?".
-- Kept on the link, so the recording itself never changes.
alter table replay_links add column changes jsonb not null default '[]';
