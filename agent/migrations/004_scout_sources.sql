-- Scout and source registry (task 4.1).
--
-- source_state: registry metadata and fetch state per source (conditional-request
-- validators, the last accepted normalised text for diffing, back-off, and a change
-- the scout LLM step has not consumed yet). One row per sources row.
create table source_state (
  source_id bigint primary key references sources (id) on delete cascade,
  registry_id text not null unique,
  company text not null default 'industry',
  category text not null,
  method text not null check (method in ('feed', 'page')),
  priority text not null check (priority in ('high', 'normal', 'low')),
  frequency text not null,
  notes text not null default '',
  -- False once the source is removed from the seed file (the source is then disabled, never deleted).
  in_registry boolean not null default true,
  -- Why the source is disabled: 'operator' (CLI or the seed file), 'removed' (left the seed file), or null.
  disabled_reason text check (disabled_reason in ('operator', 'removed')),
  etag text,
  last_modified text,
  last_hash text,
  last_text text,
  last_final_url text,
  next_check_at timestamptz,
  pending jsonb
);

-- Per-attempt detail next to the pass/fail already in source_checks.
alter table source_checks add column outcome text;
alter table source_checks add column http_status integer;
alter table source_checks add column bytes bigint;
alter table source_checks add column duration_ms integer;
alter table source_checks add column changed boolean;

-- The exact facts (verbatim quote + URL) behind a queued topic, merged across sources and scans.
create table topic_evidence (
  id bigserial primary key,
  topic_id bigint not null references topics_queue (id) on delete cascade,
  fact_hash text not null,
  statement text not null,
  quote text not null,
  source_url text not null,
  source_id bigint references sources (id) on delete set null,
  observed_at timestamptz not null,
  unique (topic_id, fact_hash)
);
create index topic_evidence_topic_idx on topic_evidence (topic_id);
