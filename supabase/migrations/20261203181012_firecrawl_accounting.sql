alter table opener.usage
  add column operation text,
  add column billing_basis text check (billing_basis in ('reported_credits','tariff_estimate','rejected','unresolved')),
  add column http_status smallint check (http_status between 100 and 599);
