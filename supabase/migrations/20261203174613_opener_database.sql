create role opener_runtime nologin;
create schema opener;
revoke all on schema opener from public, anon, authenticated, service_role;
grant usage on schema opener to opener_runtime;

create table opener.budgets (
  period date primary key check (extract(day from period) = 1),
  currency text not null default 'INR' check (currency = 'INR'),
  allocated bigint not null check (allocated >= 0),
  workflow_limit bigint not null check (workflow_limit >= 0),
  model_call_limit integer not null check (model_call_limit >= 0),
  spent bigint not null default 0 check (spent >= 0),
  held bigint not null default 0 check (held >= 0)
);

create table opener.companies (
  origin text primary key check (origin ~ '^https?://[^/]+$' and length(origin) <= 350),
  name text not null check (char_length(name) between 1 and 120),
  profile jsonb not null check (jsonb_typeof(profile) = 'object'),
  contact jsonb check (contact is null or jsonb_typeof(contact) = 'object'),
  revenue jsonb check (revenue is null or jsonb_typeof(revenue) = 'object'),
  updated_at timestamptz not null default now()
);
create index companies_updated_idx on opener.companies(updated_at);

create table opener.workflows (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('research','refine','verification')),
  started timestamptz not null default now(),
  finished timestamptz,
  period date not null references opener.budgets(period),
  status text not null default 'running' check (status in ('running','completed','failed','cancelled')),
  active_key text,
  company_origin text references opener.companies(origin) on delete set null,
  result jsonb check (result is null or jsonb_typeof(result) = 'object'),
  spent bigint not null default 0 check (spent >= 0),
  held bigint not null default 0 check (held >= 0),
  model_calls integer not null default 0 check (model_calls >= 0),
  check ((status = 'running') = (finished is null))
);
create unique index workflows_active_idx on opener.workflows(active_key) where status = 'running' and active_key is not null;
create index workflows_summary_idx on opener.workflows(period, kind, status, finished desc);
create index workflows_result_expiry_idx on opener.workflows(finished) where result is not null;
create index workflows_company_idx on opener.workflows(company_origin);

create table opener.usage (
  id uuid primary key default gen_random_uuid(),
  workflow uuid not null references opener.workflows(id),
  stage text not null check (stage in ('website','company','founder','email','revenue','opener')),
  provider text not null check (provider in ('aicredits','ollama','firecrawl','hunter')),
  model text,
  ai boolean not null,
  period date not null references opener.budgets(period),
  started timestamptz not null default now(),
  settled timestamptz,
  status text not null default 'pending' check (status in ('pending','uncertain','completed','failed','reconciled')),
  reserved bigint not null check (reserved >= 0),
  actual bigint check (actual >= 0),
  estimate bigint check (estimate >= 0),
  input integer check (input >= 0),
  output integer check (output >= 0),
  cached integer check (cached >= 0),
  credits numeric(10,3) check (credits >= 0),
  provider_id text
);
create index usage_period_idx on opener.usage(period);
create index usage_workflow_idx on opener.usage(workflow);

create table opener.research_cache (
  kind text not null check (kind in ('page','search','contact','revenue','opener')),
  cache_key text not null check (length(cache_key) = 64),
  payload jsonb not null,
  stored_at timestamptz not null default now(),
  expires_at timestamptz not null check (expires_at > stored_at),
  primary key(kind, cache_key)
);
create index research_cache_expiry_idx on opener.research_cache(expires_at);

create table opener.mailbox_checks (
  day date primary key,
  address_hash text not null check (length(address_hash) between 43 and 64),
  status text not null check (status in ('pending','valid','invalid','catch_all','unknown')),
  checked_at timestamptz not null default now()
);

alter default privileges in schema opener revoke all on tables from public, anon, authenticated, service_role;
revoke all on all tables in schema opener from public, anon, authenticated, service_role;
grant select, insert, update on all tables in schema opener to opener_runtime;
grant delete on opener.research_cache, opener.mailbox_checks, opener.companies to opener_runtime;

do $$
declare entry text;
begin
  foreach entry in array array['budgets','companies','workflows','usage','research_cache','mailbox_checks'] loop
    execute format('alter table opener.%I enable row level security', entry);
    execute format('create policy server_only on opener.%I to opener_runtime using (true) with check (true)', entry);
  end loop;
end
$$;
