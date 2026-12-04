import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { qualifyRevenue, researchRevenue } from "../lib/revenue"
import { rankRevenue } from "../lib/revenue-evidence"
import { matchTrustMrrWebsite, suppliedTrustMrrEvidence, trustMrrProfile } from "../lib/trustmrr"
import { readRevenuePage } from "../lib/extraction"
import { readCompanyRevenue } from "../lib/research-store"
import { preserveRevenueEvidence } from "../lib/evidence-preservation"
import { usageLedger, withUsage } from "../lib/usage"
import type { SourcePage } from "../lib/types"

const now = Date.parse("2026-12-03T12:00:00Z")
const asOf = "2026-12-02"
const profile = "https://trustmrr.com/startup/acme"
const date = new Date().toISOString()
const fixture = {
  targetDomain: "acme.test", profileUrl: profile, website: "https://acme.test", name: "Acme Pre-Rebrand",
  scope: "product", classification: "payment-provider-backed", paymentProvider: "stripe",
  method: "Revenue from a connected payment-provider account", quote: "Last 30 days revenue: $27,000",
  updatedAt: asOf, retrievedAt: asOf, periodStart: "2026-11-03", periodEnd: asOf,
  measurement: "trailing-30-day", amount: 27000, currency: "USD",
}

vi.mock("../lib/extraction", async original => ({
  ...await original<typeof import("../lib/extraction")>(),
  readRevenuePage: vi.fn(),
}))
vi.mock("../lib/research-store", async original => ({
  ...await original<typeof import("../lib/research-store")>(),
  readCompanyRevenue: vi.fn(),
}))

const fetch = vi.fn()
beforeEach(() => {
  vi.stubEnv("OPENER_DATABASE_URL", "")
  vi.stubEnv("OPENER_USAGE_DB", ":memory:")
  vi.stubEnv("OPENER_TRUSTMRR_AUTHORIZED_EVIDENCE_FILE", "")
  vi.stubEnv("FIRECRAWL_API_KEY", "test-only")
  vi.stubEnv("FIRECRAWL_CREDIT_INR", "0.38")
  vi.stubGlobal("fetch", fetch)
  fetch.mockReset()
  vi.mocked(readCompanyRevenue).mockReset().mockResolvedValue(undefined)
  vi.mocked(readRevenuePage).mockReset()
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

const source = (domain: string, content: string, path = "/", links: string[] = []): SourcePage => ({
  id: domain, index: 1, url: `https://${domain}${path}`, title: "Acme", content, excerpt: "", favicon: "",
  provider: "direct", cacheHit: false, publishedAt: date, retrievedAt: date, links,
})

it("matches a TrustMRR product by website and keeps trailing-30-day revenue distinct from MRR", () => {
  const observations = suppliedTrustMrrEvidence([fixture], "https://www.acme.test/", now, {})
  expect(rankRevenue(observations, now, {})).toMatchObject({
    qualification: "within", evidence: {
      measurement: "trailing-30-day", metric: "total", classification: "payment-provider-backed",
      monthlyUsd: 27000, amount: 27000, currency: "USD", periodStart: "2026-11-03", periodEnd: asOf, updatedAt: asOf,
      identity: { match: "verified", name: "Acme Pre-Rebrand" },
    },
  })
  expect(trustMrrProfile(profile + ".md?ref=company")).toBe(profile)
  expect(trustMrrProfile("https://trustmrr.com.attacker.test/startup/acme")).toBeUndefined()
  expect(trustMrrProfile("https://trustmrr.com/founder/acme")).toBeUndefined()
})

it("keeps lookalikes, other products, parent portfolios and undated data from qualifying", () => {
  const observations = suppliedTrustMrrEvidence([
    { ...fixture, name: "Acme", website: "https://similar.test" },
    { ...fixture, website: "https://acme.test/other-product" },
    { ...fixture, scope: "portfolio" },
  ], "https://acme.test", now, {})
  expect(observations.every(item => item.identity?.match === "ambiguous")).toBe(true)
  expect(rankRevenue(observations, now, {})).toMatchObject({ qualification: "insufficient", evidence: null, observations: expect.any(Array) })
  expect(matchTrustMrrWebsite("https://acme.test/product-a", "https://acme.test/product-b")).toBe(false)
  expect(matchTrustMrrWebsite("https://acme.test/product-a", "https://acme.test/product-a")).toBe(true)
  const undated = suppliedTrustMrrEvidence([{ ...fixture, periodStart: undefined, periodEnd: undefined }], "https://acme.test", now, {})
  expect(rankRevenue(undated, now, {})).toMatchObject({ qualification: "insufficient", evidence: { eligibility: "unverified-period" } })
})

it("keeps annual averages, calendar-month totals, estimates and historical comparisons distinct", () => {
  const run = (content: string, fx = {}) => qualifyRevenue([{
    ...source("acme.test", content), official: true, publishedAt: asOf, retrievedAt: asOf,
  }], "Acme", "acme.test", now, fx)
  expect(run("2026 Acme disclosed EUR 240k annual revenue on 2026-11-22.", { EUR: 1.2 })).toMatchObject({
    qualification: "within", evidence: { measurement: "annual-total", amount: 240000, currency: "EUR", monthlyUsd: 24000, metric: "total" },
  })
  expect(run("Acme posted revenue in November 2026 of $51,000.")).toMatchObject({
    qualification: "above", evidence: { measurement: "calendar-month", periodStart: "2026-11-01", periodEnd: "2026-11-30" },
  })
  expect(run("Estimated MRR is $8k–$35k.")).toMatchObject({ qualification: "insufficient", uncertainty: "estimate-overlaps",
    evidence: { classification: "estimated", rangeHigh: 35000, monthlyUsd: 8000 } })
  expect(run("Acme reported $20k MRR in 2022.")).toMatchObject({ qualification: "insufficient", historicalQualification: "within",
    evidence: { evidenceFreshness: "historical" } })
  expect(run("Acme reported $32k lifetime revenue.")).toMatchObject({ qualification: "insufficient", evidence: { measurement: "lifetime", monthlyUsd: null } })
  expect(run("Acme reported $32k MRR and $5k profit.")).toMatchObject({ qualification: "insufficient" })
})

it("stores conflicting observations and withholds current qualification across refreshes", () => {
  const page = (value: string) => ({ ...source("acme.test", value), official: true, publishedAt: asOf })
  const old = qualifyRevenue([page("Acme disclosed $20k MRR.")], "Acme", "acme.test", now)
  const next = qualifyRevenue([page("Acme disclosed $52k MRR.")], "Acme", "acme.test", now)
  expect(preserveRevenueEvidence(old, next)).toMatchObject({
    qualification: "insufficient", uncertainty: "conflicting-observations", conflicts: [{ kind: "revenue" }],
    observations: expect.arrayContaining([expect.objectContaining({ amount: 20000 }), expect.objectContaining({ amount: 52000 })]),
  })
  const failed = preserveRevenueEvidence(old, { qualification: "insufficient", evidence: null, observations: [], researchIssue: "unavailable" })
  expect(failed).toMatchObject({ qualification: "insufficient", freshness: "stale",
    evidence: { amount: 20000, eligibility: "refresh-required", retrievedAt: old.evidence?.retrievedAt } })
})

it("resolves current stored revenue before waiting for founder research and compares linked browsing references passively", async () => {
  const domain = "p4-warm.test"
  const site = source(domain, "Acme disclosed $20k MRR.", "/", [profile])
  const prior = qualifyRevenue([{ ...site, official: true }], "Acme", domain)
  vi.mocked(readCompanyRevenue).mockResolvedValue(prior)
  const stage = vi.fn()
  const result = await researchRevenue([source(domain, "Acme makes software.", "/", [profile])], [], "Acme", domain,
    new AbortController().signal, stage, new Promise(() => {}))
  expect(result).toMatchObject({ qualification: "within", freshness: "cached", references: [{ url: profile }] })
  expect(stage).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  expect(readRevenuePage).not.toHaveBeenCalled()
})

it("reuses founder evidence before a paid search and retains a negative result when a manually linked profile is inaccessible", async () => {
  const evidenceDomain = "p4-shared.test"
  const shared = [{
    url: "https://www.ycombinator.com/companies/acme", title: "Acme",
    content: `Acme founder disclosed $120k ARR on ${date.slice(0, 10)}.`, verifiedAccelerator: "yc" as const, official: false,
  }]
  const stage = vi.fn()
  expect(await researchRevenue([], [], "Acme", evidenceDomain, new AbortController().signal, stage, Promise.resolve(shared)))
    .toMatchObject({ qualification: "within", evidence: { measurement: "arr" } })
  vi.stubEnv("FIRECRAWL_API_KEY", "")
  const noEvidence = await researchRevenue([], [profile], "Acme", "p4-no-proof.test", new AbortController().signal, stage)
  expect(noEvidence).toMatchObject({ qualification: "insufficient", evidence: null, references: [{ url: profile }] })
  expect(await researchRevenue([], [profile], "Acme", "p4-no-proof.test", new AbortController().signal, stage))
    .toMatchObject({ freshness: "cached" })
  expect(stage).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  expect(readRevenuePage).not.toHaveBeenCalled()
})

it("loads authorised evidence locally and makes no provider request when the matched observation qualifies", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opener-revenue-"))
  try {
    const path = join(directory, "observations.json")
    const observed = date.slice(0, 10)
    await writeFile(path, JSON.stringify([{ ...fixture, periodStart: undefined, periodEnd: observed,
      updatedAt: observed, retrievedAt: observed }]))
    vi.stubEnv("OPENER_TRUSTMRR_AUTHORIZED_EVIDENCE_FILE", path)
    const result = await researchRevenue([], [], "Acme", "acme.test", new AbortController().signal)
    expect(result).toMatchObject({ qualification: "within", evidence: { classification: "payment-provider-backed" } })
    expect(fetch).not.toHaveBeenCalled()
  } finally { await rm(directory, { recursive: true, force: true }) }
})

it("reports budget exhaustion without dispatching searches or opening a fallback PDF", async () => {
  const id = await usageLedger().start("research", true)
  const stage = vi.fn()
  vi.stubEnv("FIRECRAWL_CREDIT_INR", "1000")
  try {
    const result = await withUsage(id, "revenue", () => researchRevenue([], ["https://p4-budget.test/annual-report-2026.pdf"],
      "Acme", "p4-budget.test", new AbortController().signal, stage))
    expect(result).toMatchObject({ qualification: "insufficient", researchIssue: "budget" })
    expect(stage).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(readRevenuePage).not.toHaveBeenCalled()
  } finally { await usageLedger().finish(id, "completed") }
})

it("tries one targeted search before one eligible PDF and skips both when a linked dashboard succeeds", async () => {
  fetch.mockImplementation(async () => Response.json({ success: true, creditsUsed: 2, data: { web: [] } }))
  const pdf = "https://p4-order.test/annual-report-2026.pdf"
  const signal = new AbortController().signal
  vi.mocked(readRevenuePage).mockImplementation(async (url, _signal, onRead) => {
    expect(url).toBe(pdf)
    expect(fetch).toHaveBeenCalledTimes(1)
    onRead?.()
    return source("p4-order.test", "Acme reported $540k annual revenue.", "/annual-report-2026.pdf")
  })
  const id = await usageLedger().start("research", true)
  try {
    expect(await withUsage(id, "revenue", () => researchRevenue([], [pdf], "Acme", "p4-order.test", signal)))
      .toMatchObject({ qualification: "within", evidence: { measurement: "annual-total", monthlyUsd: 45000 } })
    expect(JSON.parse(fetch.mock.calls[0][1].body).includeDomains).not.toContain("trustmrr.com")
    expect(readRevenuePage).toHaveBeenCalledTimes(1)
    vi.mocked(readRevenuePage).mockResolvedValueOnce(source("p4-dashboard.test", "Acme disclosed $15k MRR.", "/metrics"))
    expect(await withUsage(id, "revenue", () => researchRevenue([], ["https://p4-dashboard.test/metrics"],
      "Acme", "p4-dashboard.test", signal))).toMatchObject({ qualification: "within" })
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally { await usageLedger().finish(id, "completed") }
})
