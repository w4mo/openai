-- Phase 3 integration: data the pipeline writes and the reports read.

-- Why a run was refused (halted, workspace_busy, daily_cap, monthly_cap); null otherwise.
alter table runs add column refusal_reason text;
update runs set refusal_reason = substring(error from '^refused: (.*)$') where status = 'refused' and error like 'refused: %';

-- Topic bookkeeping for the pipeline: why the topic is in its current state.
alter table topics_queue add column status_reason text;
create index topics_queue_created_idx on topics_queue (created_at);

-- Posts the pipeline drafted or published (one row per language file and state change).
create table posts (
  id bigserial primary key,
  slug text not null,
  language text not null check (language in ('en', 'tr')),
  type text not null,
  status text not null check (status in ('drafted', 'published')),
  path text not null,
  run_id uuid references runs (id),
  topic_id bigint references topics_queue (id),
  commit_sha text,
  created_at timestamptz not null
);
create index posts_created_idx on posts (created_at);

-- One row per source check, so "failing for N days" is exact.
create table source_checks (
  id bigserial primary key,
  source_id bigint not null references sources (id) on delete cascade,
  ok boolean not null,
  error text,
  checked_at timestamptz not null
);
create index source_checks_source_idx on source_checks (source_id, checked_at);
create index source_checks_time_idx on source_checks (checked_at);

create index source_items_seen_idx on source_items (seen_at);
create index verifications_created_idx on verifications (created_at);

-- Halt/resume and code pause/resume transitions with timestamps.
create table system_state_history (
  id bigserial primary key,
  kind text not null check (kind in ('halted', 'resumed', 'code_paused', 'code_resumed')),
  reason text,
  at timestamptz not null
);
create index system_state_history_at_idx on system_state_history (at);

-- Liveness: the scheduler writes its heartbeat here on every tick.
create table heartbeats (
  name text primary key,
  owner text not null,
  at timestamptz not null,
  details jsonb
);
