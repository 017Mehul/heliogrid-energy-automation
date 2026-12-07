-- Runtime application roles need DML, not CREATE TABLE. Apply explicitly before rollout.
begin;
create table if not exists public.automation_rate_limits (
  ip_hash text primary key,
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0 check (request_count >= 0),
  updated_at timestamptz not null default now()
);
create index if not exists automation_rate_limits_updated_at_idx on public.automation_rate_limits(updated_at);
revoke all on public.automation_rate_limits from public;
commit;
