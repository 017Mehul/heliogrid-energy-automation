begin;
create table if not exists public.automation_integration_outbox (
  workflow_id uuid not null references public.automation_leads(workflow_id) on delete cascade,
  provider text not null check (provider in ('hubspot','slack','email','webhook')),
  state text not null default 'pending' check (state in ('pending','running','delivered','failed')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_until timestamptz,
  claim_token uuid,
  result_status text,
  updated_at timestamptz not null default now(),
  primary key(workflow_id,provider)
);
create index if not exists automation_outbox_claim_idx
  on public.automation_integration_outbox(available_at,lease_until)
  where state in ('pending','running');
revoke all on public.automation_integration_outbox from public;
commit;
