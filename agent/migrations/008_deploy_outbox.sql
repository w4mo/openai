-- 5.R1: deployment notifications as an outbox (idempotent per incident), the passing gate result
-- lookup by (head, base) before a deploy, and the sitemap URL set of each Search Console run (the
-- monthly index count only counts URLs still in the sitemap).

alter table audit_deployments add column if not exists notifications jsonb not null default '{}';
create index if not exists audit_gate_results_head_idx on audit_gate_results (head_commit, base_commit);
alter table search_runs add column if not exists sitemap_urls jsonb;

-- A finding the model says it fixed while no file changed is "suggested", not "proposed".
alter table audit_findings drop constraint if exists audit_findings_status_check;
alter table audit_findings add constraint audit_findings_status_check
  check (status in ('open', 'proposed', 'suggested', 'gate_failed', 'merged', 'reverted', 'reported', 'routed_to_content'));
