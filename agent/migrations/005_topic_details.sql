-- Structured topic details (scout candidates and hub refreshes), so scoring and the writer
-- read fields instead of the rendered summary. company and change_kind are columns (reports
-- and selection filter on them); the rest of the candidate (brief, models, importance,
-- entity update, source URLs, detection time, hub refresh data) is one validated jsonb
-- document (agent/src/topics/details.ts). Existing rows keep null: they are scored by the
-- legacy title heuristics.
alter table topics_queue add column company text;
alter table topics_queue add column change_kind text;
alter table topics_queue add column details jsonb;
create index topics_queue_company_kind_idx on topics_queue (company, change_kind);

-- The date a fact takes effect or happened, as stated on the source (YYYY-MM-DD), per fact.
alter table topic_evidence add column effective_date date;
