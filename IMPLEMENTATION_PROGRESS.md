# Opener implementation progress

## Phase 2 completion

The existing opener model, research providers, Supabase project, and interface layout were retained. The changes focus on provider spend, evidence quality, and reuse.

### 2A · Firecrawl accounting

- Ordinary HTML extraction and web search pass `parsers: []`. Search also excludes PDF results and disables highlights and domain tools. Normal ceilings are one credit for scrape and up to five credits for a web search with three basic scrapes.
- If the available pages and linked metrics dashboard lack qualifying evidence, revenue research may inspect one relevant PDF linked on the official site. Firecrawl’s parser is capped at four pages, with four credits reserved before dispatch. The workflow and monthly limits can block the request. No unbounded PDF request is issued.
- Each dispatch records the operation, reservation, HTTP status, provider job or request ID when available, billing basis, and settled credits. Reported credits take precedence. Where a completed response omits credits, the app uses the documented tariff and available result counts. INR remains an estimate using the configured credit rate. A rejected request without signs of an accepted job releases the hold. Failed requests with reported charges are settled. Timeouts and ambiguous failures retain their reservations for reconciliation. The existing reconciliation command records a provider-confirmed INR amount transactionally.

[Firecrawl search costs](https://docs.firecrawl.dev/features/search#cost-implications) · [Document parsing and page limits](https://docs.firecrawl.dev/features/parse)

### 2B · Contact research policy

| Policy | Behaviour |
| --- | --- |
| `standard` · default | Uses pages already collected, available official HTML, cached contact results, and cached search results. Makes zero new paid contact searches or founder inference calls. |
| `enhanced` | Allows a founder search when identity is missing and a targeted email search when no suitable recipient exists. Can use the existing founder evidence extractor as a fallback. Stops escalation once a suitable inbox is available. |
| `direct-email` | Permits a targeted search for an established founder’s published address even when a company inbox exists. An eligible founder address can also receive a Hunter check, subject to freshness, the daily guard, and budget. |

Backend callers can pass `contactPolicy` and `contactBudgetInr` to `POST /api/research`. `OPENER_CONTACT_MAX_INR` defaults to ₹4 and caps combined worst-case reservations for supplementary contact work within a single research run. The existing per-workflow and monthly checks still apply independently. There is no new frontend control. Official pages already in the research context are reused, and additional official pages check the shared extraction cache first. The candidate generator no longer creates guessed addresses. Publicly evidenced addresses are the only discovery candidates.

### 2C · Hunter verification

The latest verdict is stored by normalized address and provider. It includes the provider’s original classification, the app’s deliverability translation, catch-all and safe SMTP metadata, check and expiry dates, the workflow link, and credit and estimated INR expenditure. Completed definitive verdicts are reusable for 30 days and inconclusive ones for one day. An explicit refresh still respects the one-attempt-per-UTC-day guard. Provider outages retain the prior verdict and original timestamp. The email composer displays published founder association and mailbox deliverability independently.

[Hunter verification credit rules](https://help.hunter.io/en/articles/1935055-how-many-credits-are-used-to-verify-an-email)

### 2D · Cache and degraded states

A matching cached opener is served before model catalog validation, with a reused label and zero inference. Paid model work requires a valid catalog and an available budget. A failed page refresh can fall back to a previous extraction for up to two days after expiry, marked as earlier evidence. If all available evidence is insufficient for a fresh draft and no matching draft is cached, the workflow reports that state.

Company updates preserve higher-confidence profiles. Failed or weaker contact and revenue refreshes retain earlier evidence and its retrieval time. Conflicting founder, address, and same-period revenue evidence is preserved in bounded conflict records. Stage outcomes distinguish pending, processing, completed, cached, skipped, partial, unavailable, and failed. A supplementary error cannot retract a delivered opener.

## Files and database changes

| Area | Files |
| --- | --- |
| Firecrawl and accounting | `lib/firecrawl.ts`, `lib/extraction.ts`, `lib/usage.ts`, `lib/postgres-usage.ts`, `components/usage-settings.tsx` |
| Contact and verification | `lib/contact-discovery.ts`, `lib/contact-evidence.ts`, `lib/contact-types.ts`, `lib/hunter.ts`, `lib/mailbox.ts`, `app/api/integrations/route.ts`, `lib/schemas.ts` |
| Cache, provenance, and status | `lib/research-store.ts`, `lib/evidence-preservation.ts`, `lib/revenue.ts`, `lib/types.ts`, `app/api/research/route.ts`, `components/opener-workspace.tsx` |
| Tests and configuration | `tests/firecrawl.test.ts`, `tests/contact-policy.test.ts`, `tests/contact-evidence.test.ts`, `tests/mailbox.test.ts`, `tests/evidence-preservation.test.ts`, `tests/research-route.test.ts`, `tests/postgres.test.ts`, `vitest.config.ts`, `.env.example`, `supabase/README.md` |

Two additive migrations were applied to the existing project. [Firecrawl accounting](supabase/migrations/20261203181012_firecrawl_accounting.sql) adds three optional audit fields to the usage ledger. [Mailbox verdicts](supabase/migrations/20261203181618_mailbox_verdicts.sql) adds a private RLS table. Supabase catalog checks confirmed that the runtime role can write and anonymous clients cannot read it.

## Phase 2E validation and comparison

- Type-checking, the production build, and 45 standard tests passed. The opt-in PostgreSQL integration test also passed on an isolated database with all migrations applied. It covered concurrent budget reservations, idempotent settlement, cache expiry, a stored and reused mocked Hunter verdict, and 1,000 synthetic workflow writes.
- Mocked Firecrawl tests distinguished rejected, failed-with-charges, unknown, and tariff-estimated responses. The over-budget four-page request made zero provider calls.
- The contact fixture made zero paid searches under Standard and Enhanced with sufficient official evidence. Direct-email priority made one Firecrawl request when funded and zero when its budget was insufficient. The Hunter fixture made one request for two fresh-address lookups, then retained the original verdict after a simulated outage on expiry.
- The mocked research route returned a cached opener during a catalog outage, made zero model calls, and persisted partial and failed supplementary states. With a cache miss and the same outage, it declined generation before calling the model.
- **No additional live research workflows were needed.** The hosted ledger remained at two Phase 1 workflows and ₹3.112138 of estimated spend. The two new migrations and hosted access controls were verified using read-only queries.

| Measure | Phase 1 observed | Phase 2 evidence |
| --- | --- | --- |
| Cold contact searches | Two Firecrawl calls, eight recorded credits, ₹3.04 estimated | Zero new paid contact calls under Standard by implementation and fixture test. |
| Matching warm opener | Same draft, five page hits, zero model calls | Same reuse behaviour in the route fixture, including during catalog outage. |
| Hunter reuse | Zero live verifications in the sample | Cold and warm lookups produced one mocked request and a persisted verdict. |

**Projection.** Repeating the Phase 1 Buffer case with otherwise identical conditions would avoid the two contact searches under Standard. At the reference rate of ₹0.38 per Firecrawl credit, that is **₹3.04 less estimated spend on that case**. It is a counterfactual, and no live savings or latency change was measured. Revenue search, site scraping, and paid contact policies can still incur charges.

## Remaining limitations

- Provider invoice reconciliation is manual. Reported credits and recorded INR estimates represent different billing evidence. A provider reporting charges above its documented cap can still create a post-settlement overage.
- PDF scanning is limited to the first four pages of one official linked report. Figures outside those pages, in unlinked reports, or behind authentication can remain unavailable.
- Cached opener replay requires matching source evidence and model selection. Materially changed evidence or an expired opener can require a new model call. Evidence conflicts are retained for review without automatic identity adjudication.
- No live Hunter refresh, PDF billing comparison, or live cold cost benchmark was run in Phase 2.

## Phase 3 · Founder identification and source routing

### 3A · Audit and baseline

The existing resolver started with role phrases extracted from the submitted site and up to three supplemental official pages. It could consult one generic Firecrawl query and then an AI evidence extractor. A hardcoded publisher list controlled search-result admission. Founder recognition used exact domain anchors in some cases, but employer matching and current-role checks were permissive. The resolver discarded conflicting departures from its selected candidates and only retained alternates in a policy- and provider-specific cache. The permanent company contact record could preserve a prior founder after a failed refresh, but the discovery stage did not read that record before deciding to search. Revenue could start a duplicate search before contact research exposed reusable evidence.

The hosted baseline contained two Phase 1 workflows and one stored corroborated founder result. The cold Buffer workflow had one founder-search operation recorded at five Firecrawl credits (₹1.90 estimated at ₹0.38 per credit). Phase 2 had already stopped new paid contact searches under Standard. Phase 3 did not run a new live research workflow or repeat the Phase 1 measurements.

### 3B–3C · Registry and routing

- `lib/research-sources.ts` lists the requested accelerator and incubator, startup and product directory, bootstrapped SaaS, Indian startup, and supplementary professional sources. Entries carry official URL and domain where applicable, category, evidence and company traits, public access method and restrictions, relative reliability, and paid-search eligibility. The four public source classes without a single publisher use a positively attributed link or previously retrieved public evidence. The environment variable `OPENER_DISABLED_RESEARCH_SOURCES` accepts comma-separated registry IDs.
- Official directory URLs and available public access methods were checked before enabling routing. Startup India, SINE IIT Bombay, NASSCOM, and X are catalogued with routing disabled because a suitable public research entry point was not established. LinkedIn permits already retrieved public profiles. Login-gated content, private listings, and premium datasets are excluded. Indie Hackers is usable through public indexed evidence where available and may block direct retrieval.
- Explicit accelerator signals outrank company-trait rules. Bootstrapping, location, developer focus, and startup signals route to a small relevant set. With no strong signal, the one permitted optional founder search looks for relevant public interviews and profile evidence. Non-YC searches can include up to three relevant domains in one bounded request to make independent corroboration possible. Sufficient official or cached founder evidence stops the directory path.
- A public YC profile already linked by the company can be read through the existing guarded, cached HTTP extraction infrastructure. If the company reports YC affiliation without a link, an eligible paid policy can make one link-only targeted lookup. The linked profile is then read directly. The resolver checks the profile heading or a documented former name against company evidence, and requires its company website field to match the verified company domain exactly. It uses founder cards for primary identity evidence, retains professional links, and reuses disclosed information when applicable.

Official references consulted include the [YC directory](https://www.ycombinator.com/companies), [public YC profile structure](https://www.ycombinator.com/companies/stripe), [Techstars portfolio](https://www.techstars.com/portfolio), [IIT Bombay’s SINE listing](https://www.iitb.ac.in/academic-divisions/society-innovation-and-entrepreneurship-sine), [Startup India portal](https://www.startupindia.gov.in/content/sih/en/about_startup_portal.html), and [Firecrawl search filters and pricing](https://docs.firecrawl.dev/features/search).

### 3D–3H · Resolution, reuse, and state

- **Confirmed** requires an explicit claim on the official company site or a validated YC company profile. **Corroborated** requires distinct quotes from independent credible publishers with the target company domain anchored in reliable evidence. A single weaker or ambiguous claim remains **unconfirmed**. With no reliable founder assertion, discovery is **unresolved**. Only supported candidates with evidence of current association are selected.
- Founder, co-founder, current founder-CEO, former founder, non-founder CEO, employee, investor, and advisor assertions retain their role, source URL, evidence excerpt, and available retrieval and publication times. Supported alternatives remain in the stored evidence. An explicit official departure prevents reuse for current outreach. Older and conflicting evidence remains available for review. An isolated third-party role assertion is insufficient.
- Supplementary email and revenue processing receive the already retrieved evidence. A publicly evidenced direct work address skips further email discovery. Hunter mailbox classification, refresh rules, and founder ownership remain separate. Standard continues with zero new paid contact searches or founder inference. Enhanced and Direct-email priority retain their bounded escalation and shared spending ceiling. Firecrawl estimation, reservations, rejection handling, unknown billing state and reconciliation all remain on the Phase 2 ledger path.
- `opener.companies.contact` and the workflow result store `founderResearch`, including candidate evidence, source and affiliation references, and routing decisions. No schema, role, or migration changes were needed. Contact results retain their 12-hour cache. Recent durable founders may be reused across providers and policies for up to seven days from evidence retrieval unless the current site or recorded conflicts require reconsideration. Failed refreshes retain valid earlier evidence with the original timestamp. Routing decisions record external dispatch, cached reuse, outcome and INR estimate when known. Those details stay server-side. The frontend uses the existing activity surface for founder progress and reuse.
- Deterministic code handles routing, role/affiliation checks, deduplication, evidence classification, and contact policy. The existing optional founder extractor sees only short, otherwise unparsed excerpts when paid policy permits and a relevant role assertion remains ambiguous. Its output goes through the same source and quote validation. The opener model and layout stay as in Phase 2.

| Area | Modified files |
| --- | --- |
| Registry, role resolution, extraction | `lib/research-sources.ts`, `lib/contact-evidence.ts`, `lib/contact-types.ts`, `lib/extraction.ts`, `lib/types.ts` |
| Routing, budget metadata, and evidence reuse | `lib/contact-discovery.ts`, `lib/firecrawl.ts`, `lib/revenue.ts`, `lib/evidence-preservation.ts`, `lib/research-store.ts`, `.env.example` |
| Stream, presentation, validation | `app/api/research/route.ts`, `components/opener-workspace.tsx`, `tests/founder-research.test.ts`, `tests/contact-evidence.test.ts`, `tests/postgres.test.ts` |

### 3I · Validation and cost

- The founder fixtures exercise official roles and multiple founders, public YC profile extraction, conflicting and stale evidence, similarly named companies, explicit rebranding, independent regional coverage, cross-policy reuse, published work email and usable revenue reuse, inaccessible sources, Standard restrictions, and exhausted budgets.
- The linked YC fixture used one direct profile retrieval for two workflows, reused the cached profile on the warm run, and made zero paid searches. The targeted YC fixture made one mocked Firecrawl link lookup and no paid scrape. An independent regional corroboration fixture made one bounded mocked search. Fixtures with sufficient official evidence, a cached direct recipient, or insufficient contact budget made zero new paid lookups.
- Type-checking, production build, 56 standard tests, and the isolated PostgreSQL integration test passed. PostgreSQL covered JSONB evidence round-trip and retention, concurrent limits and settlement, cached Hunter verdicts, and 1,000 synthetic workflow writes. A read-only hosted check confirmed two existing workflows and that the runtime can read company evidence while anonymous access is denied.
- **Projected, at the Phase 1 reference rate.** A qualifying linked or cached founder case skips the paid founder lookup. If Phase 1’s five-credit search would otherwise be needed, the difference is ₹1.90 on that case. A YC link-only lookup reserves two credits (₹0.76 at the same rate), up to three credits less than the earlier search with three scrapes. Standard’s zero-paid-contact behaviour was already present in Phase 2. No new live spend, generalised savings rate, or live latency improvement was measured.

### Remaining Phase 3 limits

- Only YC has verified profile-specific parsing. Other registries are routing inputs and depend on accessible public evidence. The YC parser can safely return insufficient evidence if its page structure changes. No directory-by-directory live scrape or paid provider workflow was required.
- Unlinked changes of company domain, sparse rebranding evidence, or conflicting leadership claims can remain unresolved. The resolver prioritises avoiding a mistaken identity and retains supported evidence for review.
- Revenue without sufficient website or cached evidence waits for the bounded shared evidence collection before attempting its own search. Provider latency or rate limits can leave supplementary results partial. The core opener is delivered first.

## Phase 4 · Revenue intelligence

### 4A · Audit and baseline

The existing revenue stage accepted the extracted site and the founder/contact evidence batch. It checked an eight-hour result cache, searched for dollar amounts near revenue keywords, and converted annual amounts to monthly equivalents. When the evidence was insufficient it could fetch one dashboard, parse an official PDF, and then run a generic Firecrawl search. The renderer displayed a compact disclosure row and the source excerpt.

The audit found that a positive result could bypass newer evidence, old figures could qualify within a generic one-year window, and the result retained one selected figure instead of the competing observations. Recurring, monthly, and annual measures used coarse categories. A dashboard could require a paid rendering attempt, and a PDF could be dispatched before the cheaper search established whether it was needed. Revenue waited for supplementary contact completion even when a stored result could answer immediately. Existing Supabase JSONB can hold richer observations and conflicts without a migration.

A read-only check found two existing workflows, one official revenue qualification above the range, and zero recorded revenue-stage dispatches. The sample provides no live revenue-stage expenditure baseline.

### 4B–4C · TrustMRR access and identity

TrustMRR documents an official server-side Bearer API with a paginated list endpoint, filters, and slug-based detail lookup. Standard keys have 10 requests per minute and Premium keys 60. Listed website URLs are available for exact matching after retrieval. A dedicated exact-domain lookup was not confirmed in the endpoint documentation. Startup fields include category, primary payment provider, separate MRR and trailing-30-day revenue in USD cents, and total available revenue. Detail fields include co-founders. Public profiles can show a verification method and last-updated timestamp. An equivalent per-observation timestamp was not confirmed in the detail contract. The FAQ describes a typically hourly sync and provider-specific metric differences. Public HTML, individual Markdown profiles and limited public discovery/MCP surfaces exist. The public snapshot is not a domain lookup service. The reviewed public documentation did not establish an API-tier price, and marketplace or listing fees do not establish API costs.

TrustMRR's terms restrict the use of its data for founder targeting, and impose additional limits on republication and AI use. Opener therefore surfaces canonical public profile links already found in first-party research. It also accepts expressly authorised, manually supplied evidence from a private server file. It makes no automated TrustMRR API, profile, Markdown, MCP, or indirect Firecrawl retrieval for revenue. The manual data is used only for qualification and remains outside the opener prompt, contact discovery and draft generation.

The manual matcher uses the verified final website URL after normal redirects. It allows HTTP/HTTPS and a `www` difference but requires the same host and, for a product on a shared host, the same product path. A renamed product can match when the verified site remains the same. A lookalike name, a founder shared by multiple products, a portfolio aggregate, an anonymous listing, a parent or unrelated acquired product, or an unverified alternate host cannot qualify an individual product. Ambiguous records are retained internally without promoting their amounts into the selected result.

[API documentation](https://trustmrr.com/docs/api) · [List fields and filters](https://trustmrr.com/docs/api/list-startups) · [Slug detail schema](https://trustmrr.com/docs/api/get-startup) · [Verification and data freshness FAQ](https://trustmrr.com/faq) · [Public and authenticated access](https://trustmrr.com/llms.txt) · [TrustMRR terms](https://trustmrr.com/terms)

For the optional `OPENER_TRUSTMRR_AUTHORIZED_EVIDENCE_FILE`, supply a JSON array with up to 100 entries and a file under 64 KiB. Use it for evidence expressly authorised for Opener's intended use and keep the file outside the repository. The following is an illustrative shape with placeholder dates and a fictional listing. Amounts are in the named currency's major units.

```json
[
  {
    "targetDomain": "example.com",
    "profileUrl": "https://trustmrr.com/startup/example-placeholder",
    "website": "https://example.com/",
    "name": "Example",
    "scope": "product",
    "classification": "payment-provider-backed",
    "paymentProvider": "stripe",
    "method": "Revenue sourced from the connected payment-provider account",
    "quote": "Last 30 days revenue: $24,000",
    "updatedAt": "2026-11-30",
    "retrievedAt": "2026-11-30",
    "periodStart": "2026-11-01",
    "periodEnd": "2026-11-30",
    "measurement": "trailing-30-day",
    "amount": 24000,
    "currency": "USD"
  }
]
```

Use `reportedAt` when the source identifies an as-of date outside an explicitly bounded reporting period. A source page's update date by itself does not establish a reporting period. Provider-backed evidence requires an identified provider and methodology. It establishes the scope of a connected account's reported data and is not a financial audit.

### 4D–4G · Evidence and qualification

- Observations preserve the original amount and currency, metric, source and excerpt, company identity and scope, publication/update/retrieval dates, available period boundaries, normalised value and eligibility. The provenance labels are payment-provider-backed, officially disclosed, founder-reported, third-party reported and estimated. Qualification is a separate determination.
- Trailing-30-day sales, calendar-month sales, explicit MRR, ARR, generic monthly total and annual total stay distinct. ARR divided by 12 is a monthly recurring equivalent. Annual sales divided by 12 remain an average monthly total. Lifetime and one-time sales may remain as context. Funding, GMV, profit, valuation, projections and pricing do not qualify a business. Only a configured dated FX snapshot converts non-USD figures. The original value remains visible. Historical currency conversion is not reconstructed.
- The thresholds are below $10,000, within $10,000–$50,000 inclusive, above $50,000, and insufficient reliable evidence. Eligibility requires applicable scope, a usable date, an eligible metric and a USD value. The recency rules are 14 days for trailing-30-day evidence, 120 days for regular recurring and monthly measures, and 450 days for dated annual totals. A bare year alone cannot establish current reporting. Historical eligible amounts receive a separate comparison. Overlapping estimates are explicitly uncertain, and material differences of at least 20% of the larger amount for the same entity, metric and period withhold current qualification. Observations and conflicts stay available for internal review.
- The stage checks vetted durable evidence, already extracted pages, and the authorised input file first. If still insufficient, it waits for shared founder evidence before new paid work. It can read one previously linked official dashboard, then perform one scoped search with up to three result scrapes. Only if needed can it parse one relevant linked official report, with the existing four-page limit. A result that qualifies or has an unresolved current conflict stops paid escalation. A budget refusal stops further paid processing. The three-line opener is delivered independently.

### 4H–4J · Persistence, spend and validation

- The existing revenue JSONB fields in the company record and workflow snapshot persist observations and bounded conflict history. The runtime can reclassify available legacy official quotes and does not certify a legacy stored qualification by itself. A failed refresh retains prior evidence and its original timestamp without promoting it to a new current qualification. No database or role migration was necessary.
- Positive reuse windows are six hours for dashboard observations and payment-backed or trailing-30-day figures, 48 hours for other monthly disclosures, and 14 days for annual totals. Reporting eligibility is checked independently of cache age. Negative results cache for 45 minutes against the known linked targets. New usable local evidence can override a negative cache.
- Revenue uses the existing workflow and monthly ceilings. Paid search can reserve up to five Firecrawl credits and the optional report up to four additional credits, only when justified and available in the ledger. The direct dashboard lookup has no Firecrawl rendering fallback. Paid records keep existing settlement and reconciliation semantics. A TrustMRR link or manual record causes zero provider dispatches. The Standard contact policy still makes zero paid contact searches.
- The existing details panel shows the precise reported metric, provenance and date window, selected source, cache or historical status, and insufficient evidence or conflicting estimates where applicable. The animation starts on a real read or paid dispatch. Cached qualification can resolve before the founder stage completes.

| Area | Modified files |
| --- | --- |
| Revenue rules, lookup and source handling | `lib/revenue-evidence.ts`, `lib/revenue.ts`, `lib/trustmrr.ts`, `lib/extraction.ts`, `lib/research-sources.ts`, `lib/contact-discovery.ts` |
| Persistence, configuration and presentation | `lib/evidence-preservation.ts`, `lib/research-store.ts`, `app/api/research/route.ts`, `components/opener-workspace.tsx`, `.env.example` |
| Validation | `tests/revenue-intelligence.test.ts`, `tests/postgres.test.ts`, `tests/research-route.test.ts` |

Type-checking, the production build, 66 standard tests and the isolated PostgreSQL integration test passed. Fixtures cover exact domain and product matching, lookalikes and parent portfolios, distinct payment-backed metrics, FX and annual normalisation, estimates, historical figures, conflicting observations, failed refreshes, durable and negative cache reuse, budget refusal, linked-profile handling with no external retrieval, shared founder evidence, fallback ordering and opener completion when revenue remains unavailable. PostgreSQL exercised structured revenue evidence persistence, retention and workflow results alongside the existing budget, concurrency, Hunter and 1,000 synthetic workflow checks. A read-only hosted check confirmed existing permissions and no additional workflow or revenue-dispatch records.

**Projected expenditure.** At the Phase 1 reference rate of ₹0.38 per Firecrawl credit, a revenue cache hit, sufficiently evidenced site, free dashboard result or authorised supplied observation incurs ₹0 in additional paid revenue research. A targeted search reserves up to ₹1.90. One qualifying report can reserve up to another ₹1.52. ₹3.42 is a worst-case combined reservation for those two revenue operations when both are needed and the workflow still has room. The hosted baseline contained zero paid revenue operations. No live cost reduction, revenue coverage gain or accuracy improvement was measured, and no live research workflow was run.

### Remaining Phase 4 limitations

- Automatic TrustMRR lookup is unavailable for this outreach use. Profile links remain browsable independently, and manually supplied observations require permission and operator verification.
- Deterministic extraction is conservative on multi-company quotes, financial tables split across lines, relative dates and incomplete currencies. A JavaScript-only dashboard can remain unread; the workflow can try the scoped search or a relevant official report. The PDF cap may omit figures beyond the first four pages.
- Particular product mappings, consolidated corporate disclosures or old domain changes can require manual attribution. Source-derived payment figures cover the declared provider scope, and a missing figure does not establish low revenue.

## Phase 5 · Search coverage and provider evaluation

### 5A · Coverage audit

The existing primary stack uses guarded HTML extraction first, then Firecrawl rendering for sparse company pages. Founder and professional contact research run through policy-gated searches, verified YC profiles when relevant, and deterministic evidence checks. Revenue reuses official and contact evidence before its own bounded search and optional PDF. The three-line opener continues to use the submitted company's website evidence.

| Evidence | What the existing stack can retrieve | Where evidence still goes missing |
| --- | --- | --- |
| Official company, product and positioning | The home page and a bounded set of product, About and Contact pages. Firecrawl can render an otherwise sparse page. | Unlinked pages, locale variants, inaccessible sites and content beyond the page limit. A second index would help discover URLs in some cases but cannot overcome publisher restrictions or guarantee rendering. |
| Founders, current roles and accelerator affiliations | Official profiles, verified YC company pages, and attributable public articles. | Same-name companies, old or undated roles, and non-YC entries without sufficient corroboration remain unresolved. A deeper result set alone would not resolve identity. |
| Public work contacts | Published company-domain addresses from relevant evidence. Hunter handles eligible verification separately. | A mailbox may lack public ownership evidence or have inconclusive deliverability. Account protections, source policies and spending limits are intentional gates. |
| Interviews, revenue and business developments | The targeted searches can return indexed articles. Revenue uses period and identity checks. Linked updates and changelogs can support the opener. | A search that requires both exact name and literal domain can miss articles that link to the site without printing the domain. The three-result ceiling, selected publisher domains, missing dates, and publisher gates can further limit coverage. Opener has no separate paid news scan. |
| Recent announcements | First-party announcements within the extracted page set can be grounded and cited. | Publication dates are frequently missing. General text or a search index's relative date does not establish that an announcement is recent. No news provider was added. |

The hosted audit found two completed Buffer workflows, a corroborated founder, a recipient, and an official above-range revenue result. One cold founder search consumed five recorded credits and one cold contact search consumed three. No revenue-stage charge, failed provider request, or unreconciled reservation was present. Total recorded estimated spend was ₹3.112138 across the two workflows. End-to-end timings were about 24.9 s and 2.1 s. They are workflow timings, and provider-only latency cannot be inferred from them. The two search cache records contain three and one page payloads with 40,186 and 17,999 content characters respectively. This sample establishes one successful case and the cost of its operations. It does not show that Firecrawl has broad enough coverage or establish that another provider would resolve a missing field.

The code audit found two actionable gaps independent of provider choice. Queries used overly restrictive literal identity terms, and a warm contact result could drop the search pages that originally supported it before the revenue stage received them. Legacy cache compatibility, evidence retention, contact policy, and stricter founder ownership were preserved while closing those gaps.

### 5B · Official provider comparison

Prices and rate limits below were checked against official public documentation. Monthly projections assume 30 days at 1,000 workflows per day, with one operation per workflow unless indicated. USD projections exclude taxes, conversion, other Opener costs and temporary promotions. Free allowances are shown separately. Provider-reported capabilities and response schemas are not live coverage measurements.

| Provider | Documented capabilities and evidence metadata | Price, allowance and throughput | Integration and commercial fit |
| --- | --- | --- | --- |
| **Exa** | Semantic search with company, news, publication and financial-report categories. Search can return URL, title, publication date where available, highlights or page text, and a cost estimate. Contents reads known URLs. | Lite $4 and Auto $7 per 1,000 searches with up to ten results. Starter includes $10 monthly plus a one-time onboarding grant and 10 QPS. Developer starts at 25 QPS, Growth at 50 QPS. Contents starts at $1 per 1,000 pages per content type. Full-use search projection $4–$7/day or $120–$210/month. | Medium integration. Strong fit for potential interview and financial coverage gaps, and highlights could reduce content size. Keep query data minimal and verify the plan's retention and permitted storage before persistent use. Growth documents zero data retention. [Pricing](https://exa.ai/pricing) · [Billing and rate limits](https://exa.ai/docs/admin/billing) · [Search fields](https://exa.ai/docs/reference/search) · [Terms](https://exa.ai/terms) |
| **Tavily** | Search with domain and time filters, source URLs and titles, scored snippets, response time, and optional extracted text. Extract supports known URLs. Publication dates depend on topic and source. | Basic uses one credit and Advanced two. PAYG is $0.008/credit. Researcher includes 1,000 monthly credits and 100 RPM. PAYG and Project through Startup document 1,000 RPM, with higher Growth/Scale limits. PAYG projection $8 or $16/day and $240 or $480/month before plan allowances. The $220 Startup plan includes 38,000 credits. | Medium integration. Strong fit for a small targeted query, but overlaps Firecrawl's search plus extraction. Internal storage is documented, with publisher rights still applicable and support review for cross-customer sharing. Keep keys on the server and omit answer generation. [Credits](https://docs.tavily.com/documentation/api-credits) · [Rate limits](https://docs.tavily.com/documentation/rate-limits) · [Search fields](https://docs.tavily.com/documentation/api-reference/endpoint/search) · [Storage rules](https://help.tavily.com/articles/1612400809-storing-caching-retaining-output) · [Platform terms](https://www.tavily.com/terms) |
| **Brave Search API** | Independent web search with URLs, descriptions and available extra snippets or age metadata. LLM Context is a separate offering. Search results alone do not establish page-level proof. | Web Search $5/1,000 requests, published 50 QPS and $5/month included credit on the Web plan. The signup flow requires card verification. Full-use projection $5/day or $150/month gross. | Low integration for discovery, medium with fetching and validation. Persistent reuse requires the appropriate storage rights. That dependency and the likely need for a separate scrape reduced its fit. [Plans and storage rights](https://brave.com/search/api/) · [Rate limits](https://api-dashboard.search.brave.com/documentation/guides/rate-limiting) · [Account terms guidance](https://api-dashboard.search.brave.com/documentation/resources/help-feedback) |
| **Serper** | Search-engine results with titles, links, snippets and result-type metadata. Result snippets require source verification before qualification. A page-level extraction role was not evaluated as a replacement for the guarded reader. | Advertises 2,500 free queries and the entry pack at $50/50,000 credits, 50 QPS. Full-use entry-rate equivalents are $1/day or $30 per 30,000 query credits, with $50 bought upfront per pack. Higher tiers advertise lower unit rates. | Low for discovery, medium once page fetching and evidence checks are added. Terms describe B2B usage, prohibit mirroring without added value, and require preservation of source attribution and third-party rights. No evidence of unique coverage here. [Pricing and features](https://serper.dev/) · [Terms](https://serper.dev/terms) |
| **Jina Reader** | URL-to-text or Markdown extraction with source URL and title, and a separate keyed search endpoint. Output size drives reader token metering. Reader can help when a known public URL fails local HTML extraction. | Basic unkeyed Reader is available at 20 RPM, standard keyed Reader at 500 RPM, and premium at 5,000 RPM. Keyed search lists 100 RPM on standard tiers and starts at 10,000 tokens/request. Current paid token-package economics were not confirmed from the public dashboard without an account. Example scale at 3,000 output tokens/page is 3M tokens/day or 90M/month, multiplied by the applicable per-million-token quote. | Low transport complexity and medium integration after preserving URL guarding and handling response sizes. It overlaps direct extraction and Firecrawl and does not make publisher controls optional. Hosted API terms differ from the commercial terms for downloadable models. [Reader](https://jina.ai/reader/) · [Metering and limits](https://jina.ai/api-dashboard/rate-limit/) · [Top-up pricing](https://jina.ai/api-dashboard/pricing/) · [Legal terms](https://jina.ai/legal) |
| **Hunter** | Domain Search and Email Finder expose professional contact records and public source metadata when available. Email Verifier reports mailbox and catch-all status. There is no general-purpose page extraction. | Free 50 shared credits/month. Unified Finder costs one credit per match and Verifier 0.5 per billed check. Finder limits are 15/s and 500/min; Verifier limits 10/s and 300/min. One billed verification per workflow would use 15,000 credits/month, within the $299 monthly Scale plan's 25,000 credits. One successful discovery per workflow would require 30,000 credits/month and additional credit capacity. | Already integrated for verification under existing policy, cache and budget rules. Adding discovery would overlap public contact search and consume the user's limited credits. Provider confidence and mailbox deliverability cannot establish ownership. Treat emails as personal data and use lawful, permitted contact sources. [API and credit limits](https://help.hunter.io/en/articles/1970956-hunter-api) · [Plan prices](https://help.hunter.io/en/articles/6001212-hunter-all-in-one-outreach-plans) · [Terms](https://hunter.io/terms-of-service) |
| **Prospeo** | Person/company search and email enrichment. It returns professional contact and profile data, not retrieved web excerpts that independently establish ownership. | Free plan lists 100 credits/month, and Starter/Growth/Pro list 2,000/5,000/15,000 credits per user monthly. One credit per successful email and one per Search API page. Search Starter/Growth/Pro rate limits are 1/2/5 per second and 30/60/180 per minute. Enrichment lists 5/5/30 per second and 300/300/1,800 per minute. Full-use load is 30,000 matched-contact credits/month, or 60,000 with a separate search page per workflow. A verified current paid USD quote was unavailable in the public pricing render. | Medium integration. Overlaps existing contact research and Hunter, adds personal data handling, and has terms limiting reuse to internal B2B purposes and plan-authorised storage. Free web credits alone do not establish equivalent API entitlement. [Plan allowances](https://help.prospeo.io/en/article/plans-and-pricing-overview-cdloq9/) · [Pricing page](https://prospeo.io/pricing) · [Credit usage](https://help.prospeo.io/en/article/how-prospeo-credits-work-yso5gk/) · [Rate limits](https://prospeo.io/api-docs/rate-limits) · [Terms](https://prospeo.io/terms-of-service) |

### 5C · Shortlist, comparison and decision

**Exa Auto and Tavily Advanced** were the two candidates for potential public interview and revenue coverage. Exa's categories, dates and highlights offer tighter evidence-oriented retrieval. Tavily's scoped queries and extract support are closer to the existing Firecrawl path, and its storage permissions are better documented for an internal cache. Exa Auto projects $21/month and Tavily Advanced $48/month on PAYG at a hypothetical 10% fallback rate before recurring grants. These are incremental rate-card estimates. They say nothing about accuracy, cost per useful item, or whether duplicate sources would eliminate the benefit.

The controlled benchmark design uses the existing Buffer domain and saved company identity/queries first, without expanding the domain set. For each matched search intent, compare only source passages that support an attributable founder role or an eligible revenue observation. Count unique canonical sources and syndicated duplicates, resolve target company/domain anchors, grade source independence and dates, and record response latency, retained characters, an approximate tokens-after-filter figure and provider charges divided by unique useful items. A provider would need to recover credible additional evidence or obtain equally strong evidence at a lower incremental cost. Raw hit counts would not decide the outcome.

No shortlisted live credentials were configured. No provider account or subscription was created, and **zero paid or unpaid provider benchmark calls and zero live research workflows were run**. For six hypothetical capped search-only calls, three Exa Auto and three Tavily Advanced would meter at **$0.069** before allowances. A conservative six-call ceiling using the higher selected price is **$0.096**, without extra retrieval or summaries. No research credit was spent. The read-only database audit used already stored evidence.

**Decision: retain Firecrawl and add no supplementary API in Phase 5.** The stored case already met its research objective, and current evidence does not establish incremental coverage from either shortlisted provider. Brave and Serper add discovery plus separate page verification, Jina overlaps the existing extraction fallback, and Hunter/Prospeo do not address a demonstrated public-source coverage problem. Search provider latency, accuracy, the useful-evidence denominator, and cross-provider overlap remain unmeasured.

### 5D–5I · Implementation and routing

- Centralised Firecrawl query construction and normalisation in `lib/research-search.ts`. Search uses alternative exact company-name and domain terms for retrieval, while company/domain checks still govern acceptance. YC lookup remains link-only and constrained to the official companies path. Contact searches use the known founder, verified company and professional-contact terms. Revenue searches use financial terms and selected publisher domains. Undated materials remain usable as context without acquiring inferred dates. Existing founder and revenue freshness rules check dates when present.
- Versioned exact query cache keys retain compatibility with the previous keys. Anchor-checked evidence is also reusable across stages within a four-hour company-scoped cache. An outcome already supported by official, shared, or durable evidence stops additional work. The same Firecrawl search can now support revenue and contact processing after a warm run without replaying the query. The positive sharing cache remains bounded by stage and company and uses existing Supabase search cache storage.
- Search results retain canonical and original URLs, title, complete supporting lines, provider, purpose, retrieval time, available publication time, evidence categories and domain anchors. Duplicate URLs and normalised body copies share provenance and are not counted as separate affidavits. Copied external material cannot give a primary document extra identity anchors. Passages are capped at 8,000 characters per result, compared with the prior 18,000-character maximum. This is a code limit, not a measured reduction in model tokens or billed cost.
- External text remains data. Clear instruction-like search lines are filtered, and existing model prompts, exact quote checks and source boundaries remain in place. The query comes from sanitised identity and policy, never instructions in results. Direct retrieval retains its URL guards. Automated searches exclude TrustMRR and do not fetch gated professional profiles. The authorised TrustMRR manual mechanism is unchanged.
- Standard still pays for zero contact searches. Enhanced and Direct-email priority retain their existing opt-in limits. Firecrawl remains the only search provider and uses the Phase 2 reservation, settlement, credits estimation and unknown-billing mechanisms. A 429 rejection and ambiguous outage follow distinct ledger states, with no automatic retry or provider fan-out. The existing research stream emits activity at actual dispatch. There is no UI or schema change.

### 5J · Verification and costs

| Area | Files |
| --- | --- |
| Deterministic planning, normalisation, evidence reuse | `lib/research-search.ts`, `lib/contact-discovery.ts`, `lib/contact-evidence.ts`, `lib/revenue.ts`, `lib/revenue-evidence.ts` |
| Regression and database verification | `tests/research-search.test.ts`, `tests/postgres.test.ts` |

Type-checking, the production build, 73 standard tests and the isolated PostgreSQL integration test passed. Fixtures cover successful Firecrawl search without fallback, cache hits, warm cross-stage reuse with zero repeat paid requests, syndicated copies, publication date and provenance retention, malicious directives and misleading host syntax, and policy and budget rejection before dispatch. The 429 and 503 fixtures verify no implicit retry and the appropriate release or retention of reservations. The existing route tests confirm that supplementary failures or missing revenue do not prevent the opener. The isolated PostgreSQL run additionally verifies the legacy query cache path, normalised JSONB cache round-trip and expenditure reconciliation alongside existing transaction and 1,000-workflow checks. Cross-provider fallback and duplicate-payload tests do not apply because no additional integration was selected.

The restarted production workspace and usage endpoint both returned HTTP 200. Its server-rendered workspace markup and stylesheet references matched Phase 4.

The Phase 1 sample's five-credit founder search and three-credit contact search represented ₹3.04 estimated at the existing reference rate of ₹0.38 per credit. A cache hit in the new fixture avoids one three-credit Firecrawl request, equivalent to **₹1.14 projected** for that fixture's response. No new live spending or real-world savings were recorded. In a full-utilisation illustration, one five-credit Firecrawl search per workflow at 1,000/day would be ₹1,900/day or ₹57,000 per 30 days before the actual budget gates, website extraction, PDF work and inference. The current policy does not dispatch one search on every workflow.

### Remaining Phase 5 limitations

- The hosted dataset contains one company and no provider failures. Coverage comparisons are documented capabilities, not live benchmarks. The new query syntax and cache behaviour were fixture-verified, while ranking and provider-specific latency were not remeasured.
- Scoped search can still miss non-indexed reports, sparse or gated websites, and sources outside the chosen domains. Broader paid lookup is not employed simply to raise result counts.
- Paid contract prices for Jina token packages and Prospeo plans can require account-specific confirmation. No price or long-term spend figure was invented where public sources did not establish it.

## Phases 6–8 · Product and production release

### Phase 6 · Founder-facing workspace

The rendered baseline used strong warm typography, but the curiosity headline and unlabeled arrow gave little guidance. The opener was visually separated from founder details hidden in email composition. The updated workspace states its three-line deliverable, labels the primary action, keeps the opener ahead of context, separates founder association from mailbox status, and places evidence in compact disclosures. Copy feedback is announced and clipboard errors preserve the result. A new angle uses the stored evidence with a new inference request. The model and its original strict three-line citation contract were retained.

Chrome rendered the home and fixture-driven results at widths of 1,440, 1,100, 768, 390 and 320 CSS pixels. Checks confirmed keyboard submission, the input focus target, no document-level horizontal overflow, clipboard copy, and founder evidence access. Mobile testing used reduced-motion preference. Fixture screenshots demonstrate the product presentation independently of live provider access.

### Phase 7 · Safeguards, performance and live validation

The workspace defers both model and integration requests until their respective menus open. The full-screen procedural noise filter was removed. The reported Next.js first-load bundle was 149 kB before and after, with per-route code at 45.9 kB before and 46.9 kB after. No measured real-user speedup is claimed.

Public starts use atomic PostgreSQL counters in the existing cache table. They enforce a signed client bucket, global daily limit and shared concurrency cap. Durable storage failure closes the paid routes. Administrator usage requires a separate bearer credential. Public requests use standard contact policy, do not call local inference or Hunter verification, and must present a time-limited signature over the original source content for model refinement. JSON body limits and origin checks protect write routes. The application retains existing DNS and redirect guards, provider timeouts, ledger reservations, and restricted Supabase roles. No migration was needed.

Two live Buffer workflows were allowed with ₹6 total reserved spend at most. A read-only ledger check found one metered provider attempt and no provider-reported INR charge.

| Measure | Fresh | Warm |
| --- | --- | --- |
| Opener ready | 16.73 s | 1.60 s |
| Research stream complete | 21.56 s | 2.50 s |
| Model calls | 1 | 0 |
| Input / output tokens | 2,708 / 1,017 | 0 / 0 |
| Paid provider ledger | AICredits, ₹0.076165 estimated | No entries |
| Website page cache | 0 of 5 | 5 of 5 |
| Founder and recipient | Confirmed founder, published company contact | Both reused |
| Revenue | Official disclosure, above target range | Reused |

The existing and added regression suite passed 77 tests, plus the opt-in PostgreSQL integration test with 1,000 synthetic workflow writes, cache and ledger checks and concurrent demo quota checks. Local type-checking and production build passed. The restricted hosted role connected to the Mumbai transaction pooler over validated TLS, and the hosted anonymous role could not read data in private workflow tables.

### Phase 8 · Public release

Vercel project `opener-workspace` was created on the existing team. Production configuration uses Node 22, Mumbai region, a restricted TLS Supavisor connection, and conservative workflow limits. The browser title, description, tab icon, theme colour, Open Graph image and missing-page view use the Opener brand. Production environment writes require permission independent of project creation. The connected API denied production environment writes. After the owner authorised the CLI, production variables were set there. The Vercel team had no GitHub connection, so the production build used a source archive of the exact tested commit `78c6c02b38a6c8d5eced78f35d47e328e1044d0c`. The source repository remains private and Git-triggered deployment is not enabled.

- Production alias [opener-workspace.vercel.app](https://opener-workspace.vercel.app) served the ready release in Mumbai. The Vercel build used Node 22 and Next.js 15.5.29. Environment values, the admin token and local credential files were excluded from version control.
- Production smoke checks passed for the workspace, favicon, social image and 404. Global usage returned HTTP 403 to an anonymous caller and HTTP 200 to the authorised administrator through the production TLS pool. The production settings response reflected the ₹150 monthly and ₹3 per-workflow demo limits. The model catalogue responded. Separate read-only Firecrawl and private Hunter credential checks returned HTTP 200. Hunter is deliberately absent from public configuration.
- HTTP checks rejected enhanced contact policy and local inference, rejected an invalid scheme and bounded oversized requests. The shared quota burst test used an isolated PostgreSQL database. The production release was not load-tested.
- Production Chrome smoke checks covered 1,440 × 900 and 390 × 844, including initial rendering, keyboard submission, clear invalid-input feedback and restricted settings. A replay of the stored warm result verified the deployed browser's processing view, copy action and founder and revenue presentation. No third live research workflow was started. Desktop and mobile screenshots were captured from the public alias, with result images specifically labelled as replays.
- The browser smoke saw zero model or integration API requests during initial page load. At 1,440 pixels, compressed JavaScript transfer was 151,478 bytes in the Phase 6 Chrome run and 151,940 bytes in the final local build. Deferring network calls did not reduce the overall script transfer.

**Remaining release limits.** The public site has a small global demo quota, uses standard contact research and does not automatically send mail. Sparse sites and conflicting disclosures can still leave secondary evidence unresolved. A warm production browser replay is not evidence of provider latency on Vercel. Before expanding beyond the demo, use a representative corpus and test peak concurrency, provider throttling, Supavisor saturation and billed amounts under the actual workload.

## Founder discovery regression — 4 December 2026

The Bannerbear production workflow `c6a84aa4-d54a-418c-8323-81e3471ab463` completed its opener but stored an unresolved founder with zero candidates. Its five website pages included About, where the site presents the founder by first name. The cached About page also contained links to a founder story, but the contact crawler used a narrow path allowlist, skipped already-read URLs and never followed those story links. Its name parser also missed first-person founder statements and author bios whose name and role appear in separate elements. The remaining path routed a paid founder search toward Product Hunt based on a generic developer-product signal. Firecrawl returned HTTP 200 and reported five credits, but no usable founder claim was retained for that operation. The raw provider response was not stored, so the ledger cannot distinguish omitted search results from results rejected during normalisation. The founder search itself was neither blocked by Standard policy in this run nor rejected for budget. The unresolved contact cache could then repeat the failure.

The resolver now follows at most three relevant links surfaced by retrieved official pages. It prioritises team pages, founder stories and related articles, reuses already retrieved evidence, and stops the identity pass as soon as a credible current founder is resolved. Guarded HTML extraction preserves structured organisation fields and explicit author bios separately from article body text. The resolver checks the name and company against an explicit founder phrase and still tracks contradictory departure evidence and independent corroboration. Generic directory hints no longer narrow the fallback to a single product directory. A credible editorial or verified accelerator route can still narrow the search when supported.

Standard allows one bounded identity search if cached and official evidence remain insufficient. It continues to disallow a paid email search unless the caller selects an email escalation policy or the existing founder-email priority option. Firecrawl still reserves up to five credits (₹1.90 at the configured tariff) for a search with three extracted results, or two credits for a links-only accelerator lookup. The public workflow ceiling remains ₹3. The versioned contact cache ignores earlier unresolved decisions while retaining stored founder and source evidence. New clean unresolved results expire after ten minutes. Timed-out, failed or budget-limited discovery is ineligible for a new negative cache entry. The official contact extraction cache also has a scoped version for the richer evidence, with no schema changes or production invalidation.

Changed files are `lib/contact-discovery.ts`, `lib/contact-evidence.ts`, `lib/extraction.ts`, `tests/founder-research.test.ts`, and `tests/extraction.test.ts`. The full suite passed all 82 tests with PostgreSQL enabled. Type-checking and the production build passed. Fixtures cover older unresolved evidence, a linked founder story, author blocks outside the body, conflicting claims, current non-founder CEOs, co-founders, unrelated companies, credible independent interviews, exhausted budgets, provider failure, and Standard avoiding paid email searches.

One selectively refreshed Bannerbear workflow ran on the production build locally in public-demo mode against real providers and the existing Supabase database. Workflow `9a800508-c55e-4238-8889-4324e77439a5` returned **Jon Yongfook**, confirmed, with the official excerpt “I'm Jon Yongfook the founder of Bannerbear.” No credible direct address or company fallback was retained, and Hunter was not called. [Official founder story](https://www.bannerbear.com/journey-to-10k-mrr/)

| Measurement | Original production run | Selective refresh |
| --- | ---: | ---: |
| Website pages reused | 0 of 5 | 5 of 5 |
| Model calls | 1 | 0 |
| Input / output tokens | 2,639 / 1,401 | 0 / 0 |
| Metered provider requests | 2 | 1 |
| Documented direct founder-page requests | unavailable | 2 |
| Time until opener, measured by client | unavailable | 2.59 s |
| Total client-observed duration | unavailable | 14.10 s |
| Total persisted workflow duration | 20.26 s | 12.52 s |
| Firecrawl reported credits by stage | 5 founder | 4 email |
| Estimated founder expenditure | ₹1.90 | ₹0 |
| Estimated total expenditure | ₹1.994262 | ₹1.52 |

The ledger has no provider-confirmed INR charge for either run. Direct website and DNS requests are not aggregated into a global request count. The refresh used a cached opener and shifted spend to the separate email task, so its total cost difference does not measure a general workflow saving. A page without a suitable public link or credible corroborating evidence may still remain unresolved. Paid fallbacks may be skipped under the existing budget or deadline.

Runtime fix commit `a6d303d`.

Production deployment `dpl_ERDJjvmD4yhou8C5oGK9sDgURcum` is Ready and serves the public Opener alias. The deployed browser displayed the confirmed founder, official source, blank recipient and LinkedIn fallback when replaying the recorded live response. No second paid Bannerbear workflow was performed.
