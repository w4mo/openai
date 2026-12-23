-- Search Console snapshots (task 5.1). Days are Search Console days: Pacific-time calendar
-- days (America/Los_Angeles), stored as dates. Query strings and page URLs are
-- attacker-controllable text: stored as data only, length-capped here as well as in code.

-- Per day and country: the target query's own numbers (the success metric).
create table search_target_daily (
  day date not null,
  country text not null check (char_length(country) between 1 and 8),
  query text not null check (char_length(query) <= 200),
  clicks integer not null check (clicks >= 0),
  impressions integer not null check (impressions >= 0),
  ctr double precision not null,
  position double precision not null,
  primary key (day, country, query)
);

-- Per day: the top queries (per country) and top pages ('' country = all countries), ranked by clicks.
create table search_top_daily (
  day date not null,
  kind text not null check (kind in ('query', 'page')),
  country text not null default '',
  key text not null check (char_length(key) <= 500),
  rank integer not null,
  clicks integer not null check (clicks >= 0),
  impressions integer not null check (impressions >= 0),
  ctr double precision not null,
  position double precision not null,
  primary key (day, kind, country, key)
);

-- Which parts of a day were fetched, and when (a day refetched later overwrites its parts).
create table search_days (
  day date primary key,
  target_fetched_at timestamptz,
  queries_fetched_at timestamptz,
  pages_fetched_at timestamptz
);

-- One row per daily job run (per run day, also Pacific time): outcome and what was known then.
create table search_runs (
  run_day date primary key,
  status text not null check (status in ('ok', 'partial', 'failed', 'unavailable')),
  reason text,
  data_through date,
  sitemap_size integer,
  inspected integer not null default 0,
  errors jsonb not null default '[]',
  finished_at timestamptz not null
);

-- URL Inspection results, one row per URL and Pacific day it was inspected.
create table search_index_status (
  url text not null check (char_length(url) <= 500),
  checked_day date not null,
  verdict text not null,
  coverage_state text not null,
  last_crawl_time timestamptz,
  checked_at timestamptz not null,
  primary key (url, checked_day)
);
create index search_index_status_day_idx on search_index_status (checked_day);
