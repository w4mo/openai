-- Model Ledger agent state. Money is stored as integer micro-dollars (1e-6 USD).

create table system_state (
  id smallint primary key default 1 check (id = 1),
  halted boolean not null default false,
  halted_reason text,
  halted_at timestamptz,
  code_changes_paused boolean not null default false,
  code_changes_paused_reason text,
  updated_at timestamptz not null default now()
);
insert into system_state (id) values (1);

create table sources (
  id bigserial primary key,
  kind text not null check (kind in ('rss', 'atom', 'page', 'api')),
  url text not null unique,
  name text not null,
  enabled boolean not null default true,
  last_checked_at timestamptz,
  last_success_at timestamptz,
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  last_error text,
  created_at timestamptz not null default now()
);

create table source_items (
  id bigserial primary key,
  source_id bigint references sources (id) on delete set null,
  url text not null,
  url_hash text not null unique,
  content_hash text,
  title text,
  published_at timestamptz,
  seen_at timestamptz not null
);
create index source_items_content_hash_idx on source_items (content_hash);

create table topics_queue (
  id bigserial primary key,
  title text not null,
  summary text,
  score numeric(6, 2) not null,
  status text not null default 'queued'
    check (status in ('queued', 'claimed', 'drafted', 'published', 'rejected', 'discarded')),
  dedupe_key text not null unique,
  source_item_ids bigint[] not null default '{}',
  claimed_by text,
  claimed_at timestamptz,
  attempts integer not null default 0,
  created_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create index topics_queue_pick_idx on topics_queue (status, score desc, id);

create table runs (
  id uuid primary key,
  role text not null check (role in ('scout', 'writer', 'verifier', 'auditor')),
  model text not null,
  status text not null
    check (status in ('running', 'succeeded', 'failed', 'budget_exceeded', 'violation', 'crashed', 'refused')),
  dry_run boolean not null,
  started_at timestamptz not null,
  finished_at timestamptz,
  input_summary text not null default '',
  outcome jsonb,
  error text,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_read_tokens bigint not null default 0,
  cache_creation_tokens bigint not null default 0,
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  reserved_micros bigint not null default 0 check (reserved_micros >= 0),
  budget_day date not null,
  budget_month text not null
);
create index runs_started_idx on runs (started_at desc);
create index runs_running_idx on runs (started_at) where status = 'running';

-- One row per day and per month; locked FOR UPDATE during reserve/settle.
create table budget_periods (
  period text primary key,
  spent_micros bigint not null default 0 check (spent_micros >= 0),
  reserved_micros bigint not null default 0 check (reserved_micros >= 0),
  updated_at timestamptz not null default now()
);

-- Append-only money movements, for audit and reconciliation with budget_periods.
create table spend_ledger (
  id bigserial primary key,
  run_id uuid not null references runs (id),
  kind text not null check (kind in ('reserve', 'release', 'spend')),
  amount_micros bigint not null,
  budget_day date not null,
  budget_month text not null,
  created_at timestamptz not null
);
create index spend_ledger_run_idx on spend_ledger (run_id);

create table verifications (
  id bigserial primary key,
  run_id uuid references runs (id),
  topic_id bigint references topics_queue (id),
  draft_path text not null,
  verdict text not null check (verdict in ('approved', 'rejected')),
  attempt integer not null check (attempt >= 1),
  reasons jsonb not null default '[]',
  created_at timestamptz not null
);
create index verifications_draft_idx on verifications (draft_path);

create table events (
  id bigserial primary key,
  run_id uuid references runs (id),
  type text not null,
  severity text not null check (severity in ('info', 'warning', 'critical')),
  message text not null,
  details jsonb,
  created_at timestamptz not null
);
create index events_created_idx on events (created_at desc);
create index events_type_idx on events (type, created_at desc);

create table locks (
  name text primary key,
  owner text not null,
  expires_at timestamptz not null
);
