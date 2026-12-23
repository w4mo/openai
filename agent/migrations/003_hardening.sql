-- Hardening after the adversarial test pass.

-- A verdict is bound to content: the git blob id of the exact file the verifier saw.
alter table verifications add column content_hash text;

-- Written before a publish is attempted and resolved after it; a pending row found on
-- recovery is reconciled against origin/main (the commit's Agent-Run trailer).
create table publish_intents (
  run_id uuid primary key references runs (id),
  topic_id bigint references topics_queue (id),
  paths jsonb not null default '[]',
  status text not null default 'pending' check (status in ('pending', 'published', 'not_published')),
  commit_sha text,
  created_at timestamptz not null,
  resolved_at timestamptz
);
create index publish_intents_pending_idx on publish_intents (created_at) where status = 'pending';
