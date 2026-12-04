# Opener database

Opener uses the dedicated **Opener** Supabase project in Mumbai (`ap-south-1)) on the Free tier. The application connects over verified PostgreSQL TLS with a restricted login. The browser continues to use Opener’s existing routes and Settings interface.

## Schema

| Table | Responsibility |
| --- | --- |
| `opener.companies` | One row per redirected company origin. Stores the latest business profile and time-stamped founder, email, and revenue evidence through linked research records. |
| `opener.research_cache` | Bounded, expiring JSON evidence and results keyed by type and SHA-256 digest. Page records preserve extracted text, source link, title, and extraction metadata. |
| `opener.workflows` | Research, refinement, and verification history. Includes execution times, status, compact opener/evidence snapshots, company reference, and per-workflow counters. A unique partial index prevents duplicate active research. |
| `opener.usage` | One entry per provider attempt. Includes model, stage, reported token usage, credits, estimated and confirmed costs, settlement status, and timestamps. |
| `opener.budgets` | INR allocation and limits per UTC calendar month, plus committed spending and held reservations in integer millionths of a rupee. |
| `opener.mailbox_checks` | One manual Hunter attempt per UTC day, shared across app processes. Stores an HMAC address digest and status. |
| `opener.mailbox_verdicts` | Latest Hunter mailbox verdict per normalized professional address, with provider status, dates, cost and workflow. |

The migration creates private schema grants and row-level policies for the runtime role only. SSL verifies the certificate chain and destination hostname. The runtime role has data access for Opener and lacks schema creation, role administration, and access to browser-facing data. The app requires no Supabase Auth, secret API key, or public database route.

## Deployment

1. Apply all [migrations](migrations/) in order to a dedicated project using its owner account.
2. Provision a restricted login as a member of `opener_runtime` with a strong unique password. Use a credential manager and keep provisioning secrets out of migration files. The local application’s login has already been provisioned.
3. Download the database CA from Supabase and mount it with the service. Set server-only `OPENER_DATABASE_URL` and `OPENER_DATABASE_CA`. Keep TLS settings out of the connection string. Use the direct endpoint on IPv6-capable hosts. For IPv4-only hosts, confirm the connection parameters and custom login with Supabase’s pooler before rollout. [Supabase connection guide](https://supabase.com/docs/guides/database/connecting-to-postgres) · [Supabase TLS guide](https://supabase.com/docs/guides/platform/ssl-enforcement)
4. Set `OPENER_MONTHLY_BUDGET_INR`, `OPENER_MAX_WORKFLOW_INR`, and `OPENER_MAX_MODEL_CALLS` before the first request for a new UTC month. The initial values are copied into the monthly budget row. Change an existing period intentionally through an administrative SQL update using integer millionths of INR. Never reset held or spent counters to change a limit.

With no Postgres URL, a standalone installation can still use the SQLite ledger and bounded memory caches. Once configured, database failures pause paid processing. A configured database never silently falls back to a second budget.

The new database starts with an empty ledger. The project workspace had no prior production SQLite ledger to transfer. Existing deployments with historical SQLite spend should retain their files and backfill and reconcile current-month spend before switching the application URL.

## Cache, retention and concurrency

| Data | Cache validity |
| --- | --- |
| Extracted pages | 6 hours |
| Search results | 4 hours, or 30 minutes for an empty result |
| Founder and recipient research | 12 hours, or 30 minutes when no contact evidence was found |
| Revenue qualification | 8 hours, or 45 minutes for insufficient evidence |
| Validated opener | 12 hours, keyed to the company URL, model selection, and compressed source content |

Expired entries are ignored during normal lookups. Page extracts stay eligible for use as explicitly stale evidence for two days after expiry when a refresh fails. A bounded maintenance pass runs on application traffic, at most once every 30 minutes per process, with a database lock to prevent simultaneous cleanup. It clears workflow result bodies after 14 days, ages out company snapshots after 30 days of inactivity, and removes mailbox checks and verdicts after 90 days. Workflow and usage rows remain for accounting. Archive older ledger rows according to operational and retention requirements.

Budget reservations lock the shared monthly row and the workflow before dispatching a provider call. Settlement can release a reservation once. Ambiguous requests keep their holds. Use the existing `scripts/reconcile-usage.mjs` command with the row identifier and a confirmed provider amount to settle an unresolved charge or replace an estimate. Counter and ledger updates occur in one transaction. A price deviation reported by a provider can exceed a reservation and remains visible in Settings.

## Validation

- Hosted migration applied successfully. All six tables have row-level security. Anonymous and authenticated roles lack read privileges. Supabase’s security advisor returned zero findings.
- The production build connected as the restricted login with certificate and hostname validation. No database connection settings appeared in the browser bundle.
- A live Buffer workflow stored its opener, company and revenue evidence, and metered cost in Supabase. A second app process received HTTP 409 while that workflow was active. After restarting the server, the repeat reused five pages and the same opener, with zero inference calls or additional recorded spend. The browser Settings drawer matched the ledger at ₹3.1121 in estimated consumption.
- A deliberately inaccessible database returned HTTP 503 before dispatching research. The normal app remained connected.
- The standard suite passes 38 tests. The opt-in Postgres integration test separately passed cache expiry, duplicate handling, concurrent budget reservations, one-time settlement, and 1,000 synthetic workflow writes in roughly 1.6 seconds on local PostgreSQL. The synthetic run did not use provider quotas.

To repeat the isolated integration test, apply the migration to a fresh local Postgres database with Supabase’s standard roles, add a test login to `opener_runtime`, and set `OPENER_TEST_DATABASE_URL` when running `pnpm exec vitest run tests/postgres.test.ts`. The test refuses non-loopback endpoints.

At 1,000 workflows per day, the workload averages about 42 starts per hour. PostgreSQL locks are limited to short accounting transactions. The runtime connection pool permits four connections per process. The 500 MB Free tier is appropriate for initial traffic with bounded cache and history, and actual database size, egress and bursts should be monitored. Heavy reuse of long page extracts can make egress the first quota to reach. The local throughput test covers database operations; it does not represent hosted provider or end-to-end capacity. [Supabase plan limits](https://supabase.com/pricing)
