alter table public.automation_leads
  add column if not exists qualification_factors jsonb not null default '{}'::jsonb;
