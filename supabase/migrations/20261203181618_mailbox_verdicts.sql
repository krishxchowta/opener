create table opener.mailbox_verdicts (
  email text not null check (email=lower(btrim(email)) and length(email) between 3 and 254),
  provider text not null check (provider='hunter'),
  verdict text not null check (verdict in ('valid','invalid','catch_all','unknown')),
  provider_status text not null check (length(provider_status) between 1 and 80),
  checked_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > checked_at),
  catch_all boolean,
  metadata jsonb not null check (jsonb_typeof(metadata)='object'),
  workflow uuid not null references opener.workflows(id),
  credits numeric(10,3) not null check (credits >= 0),
  estimated_inr numeric(15,6) not null check (estimated_inr >= 0),
  primary key (email, provider)
);
create index mailbox_verdicts_workflow_idx on opener.mailbox_verdicts(workflow);
create index mailbox_verdicts_checked_idx on opener.mailbox_verdicts(checked_at);
alter table opener.mailbox_verdicts enable row level security;
revoke all on opener.mailbox_verdicts from public, anon, authenticated, service_role;
grant select, insert, update, delete on opener.mailbox_verdicts to opener_runtime;
create policy server_only on opener.mailbox_verdicts to opener_runtime using (true) with check (true);
