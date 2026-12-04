# Opener

Opener researches a company's public website and drafts a specific, evidence-backed three-line cold email opener. You can edit, copy, or refine it using the same sources. Founder identity, public professional contact, and revenue qualification appear as supplementary evidence when available. Email actions open an editable draft and do not send it.

**Public demo** [opener-workspace.vercel.app](https://opener-workspace.vercel.app). The source repository is private. The deployment uses the tested release commit `78c6c02`. The full phase record and release verification are in [IMPLEMENTATION_PROGRESS.md](IMPLEMENTATION_PROGRESS.md).

## Local setup

1. Install Node.js 22 and pnpm.
2. Run `pnpm install --frozen-lockfile`.
3. Copy `.env.example` to `.env.local`. Set `AICREDITS_API_KEY` for cloud inference. Add Firecrawl and its credit rate if needed for rendering and external search.
4. Run `pnpm dev` and open [localhost:3000](http://localhost:3000/).

For an isolated single-server evaluation, local SQLite can track spending. Public mode requires PostgreSQL. See [Supabase setup and migrations](supabase/README.md).

## Architecture

Next.js App Router, TypeScript, React, Radix and CSS provide the workspace. Node route handlers stream actual stage transitions and present the opener before optional research finishes. Supabase PostgreSQL stores cache entries, evidence, usage and budget reservations under a restricted server login. There is no browser database client or direct workflow history API.

Website extraction uses guarded HTTP and Cheerio, with Firecrawl for sparse pages, targeted searches and one limited relevant report if needed. Code builds queries, matches identities, deduplicates sources, selects excerpts, normalises revenue and validates citations. AICredits runs the existing structured opener model and bounded repairs or refinements. Ollama is available in private installations. Hunter provides optional mailbox verification, distinct from evidence of ownership. TrustMRR remains a linked reference or expressly authorised manual evidence in private mode. The public demo does not ingest manual TrustMRR files.

Typical cache windows are six hours for extracted pages, four hours for searches, and twelve hours for contact results and validated openers. Revenue has source-dependent freshness. Cached openers are keyed to model selection and compressed site evidence. Edited chat context stays in browser session storage.

## Vercel and environment

Use Node 22, Mumbai region, Next.js defaults, and the Supavisor transaction pooler on port 6543. Check deployment and TLS connectivity using the restricted Opener runtime login. A checked-in CA file or credentials are unnecessary. See [Vercel Functions limits](https://vercel.com/docs/functions/limitations) and [Supabase pooling](https://supabase.com/docs/guides/database/connecting-to-postgres/pooling-and-limits).

| Variable | Purpose |
| --- | --- |
| `AICREDITS_API_KEY` | Required for cloud generation. |
| `FIRECRAWL_API_KEY`, `FIRECRAWL_CREDIT_INR` | Guarded rendering and search with the configured INR credit rate. |
| `OPENER_DATABASE_URL` | Restricted server-only TLS database connection. Required in public mode. |
| `OPENER_DATABASE_CA_BASE64` or `OPENER_DATABASE_CA` | Optional custom trust root, encoded PEM for Vercel or file path for local use. |
| `OPENER_PUBLIC_DEMO`, `OPENER_DEMO_SECRET` | Enable public limits and sign expiring refinement grants. Use a random secret of at least 32 characters. Vercel enables public mode automatically. |
| `OPENER_ADMIN_TOKEN` | Separate admin bearer credential, at least 32 characters. If absent, public usage access stays closed. |
| `OPENER_PUBLIC_URL` | Canonical origin for social metadata. |
| `OPENER_DEMO_CLIENT_LIMIT`, `OPENER_DEMO_DAILY_LIMIT` | Defaults are four starts per client per 15 minutes and 20 global starts per UTC day. Research and model refinements share the limits. |
| `OPENER_DEMO_WORKFLOW_INR`, `OPENER_DEMO_MONTHLY_INR` | Default public ceilings of ₹3 per workflow and ₹150 per month, capped by the existing ledger allocation. |
| Other variables | See [the environment template](.env.example) for private mode, provider endpoints, and credit tuning. |

Keep credentials in server-only Vercel environment variables. Do not deploy local credential files, local endpoints, or the private TrustMRR evidence file. The public workspace prioritises finding a published founder address, within the existing ₹3 total workflow ceiling. Standard API requests without the founder priority option continue to skip paid contact searches. The demo uses Hunter’s Found-only Email Finder as a fallback after official and cached evidence. An address must also be supported by a current official company page before Opener suggests it. Finder and optional mailbox verification share a 10-credit allowance, limits active workflows, and only accepts model refinements for a recently issued draft. It fails closed if persistent quota accounting is unavailable. Operational usage is admin-only.

## Verification

Run `pnpm lint`, `pnpm test` and `pnpm build`. For PostgreSQL integration, apply the existing migrations to an isolated local PostgreSQL instance and pass its restricted runtime URL as `OPENER_TEST_DATABASE_URL` when running `pnpm exec vitest run tests/postgres.test.ts`.

The controlled Buffer validation used two workflows and one inference call. The fresh opener took 16.73 s with ₹0.076165 estimated provider spend. The matching warm opener took 1.60 s, reused five pages, and recorded no provider charge. These timings are a single-company sample. Production browser checks replayed the saved warm result to stay within the two-workflow limit.

## Limitations

Sparse websites, inaccessible sources, undated disclosures and ambiguous company identities can leave supplementary evidence unavailable. Mailbox status is not proof of ownership. Provider charges can differ from estimates. Hosted scale and broader accuracy require representative measurement. The public demo limits deliberately prevent 1,000 requests per day.

## Internship technical explanation

Code handles guarded URL retrieval, cache lookup, source ranking, founder and contact checks, revenue normalisation, evidence validation, and transactional spending limits. The model turns selected excerpts into three cited lines and handles bounded refinements. In two Buffer runs, the fresh opener arrived in 16.7 seconds and used one call with 2,708 input and 1,017 output tokens, costing an estimated ₹0.076165. The repeat arrived in 1.6 seconds with zero inference or provider spend. At 1,000 fresh runs per day, that text-only sample projects about ₹76/day for inference. One five-credit Firecrawl search per run at the configured ₹0.38/credit could add ₹1,900/day. The demo caps starts at 20/day. Scaling beyond it would require measuring provider quotas, controlling simultaneous long-lived requests, monitoring database pool saturation, and keeping extraction and inference within the 54-second research deadline.
