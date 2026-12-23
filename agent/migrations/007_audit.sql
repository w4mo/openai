-- Auditor (tasks 5.2-5.4): audit runs, their findings, code gate results and the deployment
-- state machine of a merged auditor change (resumable after a restart).
-- (006 is reserved for the Search Console work.)

create table if not exists audits (
  id uuid primary key,
  started_at timestamptz not null,
  finished_at timestamptz,
  status text not null check (status in ('running', 'completed', 'failed', 'refused')),
  dry_run boolean not null,
  base_commit text,
  head_commit text,
  run_ids text[] not null default '{}',
  summary jsonb,
  error text
);
create index if not exists audits_started_idx on audits (started_at);

create table if not exists audit_findings (
  id bigserial primary key,
  audit_id uuid not null references audits (id) on delete cascade,
  key text not null,
  source text not null check (source in ('checker', 'content_gate', 'site_scan', 'search', 'model', 'gate')),
  category text not null,
  priority text not null check (priority in ('P0', 'P1', 'P2', 'P3')),
  title text not null,
  detail text not null default '',
  evidence jsonb not null default '[]',
  pages text[] not null default '{}',
  fixable boolean not null default false,
  status text not null check (status in ('open', 'proposed', 'gate_failed', 'merged', 'reverted', 'reported', 'routed_to_content')),
  created_at timestamptz not null
);
create index if not exists audit_findings_audit_idx on audit_findings (audit_id);

create table if not exists audit_gate_results (
  id bigserial primary key,
  audit_id uuid not null references audits (id) on delete cascade,
  base_commit text not null,
  head_commit text not null,
  status text not null check (status in ('passed', 'failed', 'error')),
  failed_step text,
  steps jsonb not null default '[]',
  diff_summary jsonb,
  comparison jsonb,
  log_dir text,
  created_at timestamptz not null
);
create index if not exists audit_gate_results_audit_idx on audit_gate_results (audit_id);

create table if not exists audit_deployments (
  id bigserial primary key,
  audit_id uuid not null references audits (id) on delete cascade,
  run_id text,
  base_commit text not null,
  commit text not null,
  phase text not null,
  revert_commit text,
  live_before text,
  pre_sitemap jsonb not null default '[]',
  health jsonb not null default '{}',
  error text,
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create index if not exists audit_deployments_phase_idx on audit_deployments (phase);
