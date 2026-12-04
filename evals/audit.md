# Opener technical audit

## Live production-build checks

These checks used public websites and a separate SQLite ledger. AICredits token counts came from provider responses. Firecrawl estimates used ₹0.38 per credit, a rounded reference from the published Hobby monthly price and the catalog’s observed INR exchange rate. Hunter remained manual. The checks consumed zero Hunter credits and sent zero emails. [AICredits pricing](https://aicredits.in/docs/pricing) · [Firecrawl pricing](https://www.firecrawl.dev/pricing) · [Hunter verification credits](https://help.hunter.io/en/articles/1935055-how-many-credits-are-used-to-verify-an-email)

| Cold cloud workflow | Opener available | Full workflow | AICredits estimate | Firecrawl credits | Total estimate |
| --- | ---: | ---: | ---: | ---: | ---: |
| Buffer | 17.7 s | 29.1 s | ₹0.106 | 8 | ₹3.146 |
| PostHog | 24.2 s | 27.6 s | ₹0.216 | 8 | ₹3.256 |
| Excalidraw | 9.6 s | 15.0 s | ₹0.084 | 8 | ₹3.124 |

Buffer’s public metrics dashboard qualified it above the target range. PostHog’s site supported a current founder, and the revenue check returned insufficient evidence. Excalidraw’s JavaScript app required Firecrawl rendering and produced a cited opener. Separate production runs selected a current co-founder from Linear’s leadership page and withheld a founder suggestion for Baremetrics after excluding historical evidence. [Buffer metrics](https://buffer.com/metrics) · [PostHog company information](https://posthog.com/about) · [Linear leadership](https://linear.app/about) · [Baremetrics acquisition disclosure](https://baremetrics.com/blog/i-sold-baremetrics)

The warm Buffer repeat reused all four pages and recorded zero paid requests. The second Linear run reused all five pages and made zero model calls, although supplementary search still incurred a charge. A browser-based Buffer revision preserved the previous opener and restored it after a refresh. The revision used one model call, estimated at ₹0.079. The draft review gate, separate source excerpts, and Settings drawer were exercised in the browser. Before the local-model check, the raw ledger and usage API matched at ₹9.604001, 13,812 input tokens, and 7,142 output tokens.

Across seven cloud research attempts in the final ledger, including five completions and two deliberate address rejections, research averaged ₹1.36 per attempt and ₹1.91 per completion. Both figures include two zero-cost warm completions and exclude the separate refinement. The three cold completed workflows averaged ₹3.18, including ₹0.14 of inference and eight Firecrawl credits each. These are observed sample averages, with costs estimated from usage. They are sensitive to cache hit rate and which optional stages run.

The invalid hostname and a private address stopped before inference. A separate zero-budget server returned HTTP 402 before creating any usage entry. The automated suite checks SQLite persistence, concurrent reservations, duplicate settlement, failed and uncertain attempts, call limits, recovery from a provider 429, grounding-related schemas, URL safety, and revenue classification. Complete page extracts, inference prompts, addresses, and credentials are excluded from the ledger.

## Projection at 1,000 workflows per day

With the three-workflow cold sample at the same reference rates, 1,000 attempts with all workflows completing would use approximately **₹3,175 per day and ₹95,254 over 30 days**, including about ₹135 per day for inference. This is a rate-based estimate before tax. It excludes hosting and optional Hunter verification. It assumes 8,000 Firecrawl credits per day, or 240,000 over 30 days. Firecrawl’s per-credit cost depends on the subscribed volume and overages, so a production plan can materially change the estimate. Hunter’s optional manual quota is limited to one lookup attempt per UTC day. [Firecrawl plan and credit units](https://www.firecrawl.dev/pricing)

At that credit volume, Firecrawl’s published monthly Growth plan includes 500,000 credits for USD 399. At the ₹93.08/USD reference rate and the same observed model usage, that plan would put the estimate at **about ₹41,200 per month, or ₹1,373 per day**, before tax and hosting. This is a planning scenario. The live test did not use or purchase that plan. [Firecrawl monthly plan](https://www.firecrawl.dev/pricing)

The cold sample finished in roughly 15–29 seconds end to end. At 1,000 requests spread evenly over a day, that implies roughly 0.3 concurrent workflows on average. Concentrated arrivals matter more. One process accepts eight concurrent research streams. At the measured latencies, eight busy slots would sustain about 16–32 workflows per minute before upstream throttling, extractions that approach timeouts, or cancellation. That is a capacity estimate rather than a load-test result.

Firecrawl search and rendering dominate the sample cost. Provider quotas, concurrent renderer capacity, and AICredits throttling are the main burst constraints. Website delays and retry loops consume stream slots. Short, transactional SQLite writes suit a single durable host at this nominal volume. Replicas on different hosts need shared reservations and distributed deduplication before accepting the same traffic. The current ₹500 monthly setting deliberately limits volume. Raise the app allocation alongside provider key ceilings and quota when authorizing larger workloads.

## Remaining verification limits

- Standard AICredits chat responses supply token usage. This run had no scoped billing credential for wallet-charge comparison. Confirmed provider charges can be reconciled separately.
- Exact excerpts and numerical matches are checked deterministically. The model still makes qualitative editorial judgments.
- External sites and founder profiles can be missing, paywalled, or ambiguous. The app retains the opener and uses an official company inbox when there is adequate public evidence for it.
- Live Hunter mailbox verification and sustained 1,000-workflow traffic were outside this test run.
