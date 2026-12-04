import { afterEach, expect, it, vi } from "vitest"
import { firecrawlBilling, firecrawlScrapeOptions, reportPdfPageLimit, requestFirecrawl } from "../lib/firecrawl"
import { UsageLedger, usageLedger, withUsage } from "../lib/usage"

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it("distinguishes rejected, failed with charges, unknown and tariff-estimated requests", () => {
  expect(firecrawlBilling(402, { success: false }, undefined)).toMatchObject({ status: "failed", credits: 0, billingBasis: "rejected" })
  expect(firecrawlBilling(500, { success: false, creditsUsed: 2 }, undefined)).toMatchObject({ status: "failed", credits: 2, billingBasis: "reported_credits" })
  expect(firecrawlBilling(504, { success: false, jobId: "pending" }, undefined)).toMatchObject({ status: "uncertain" })
  expect(firecrawlBilling(200, { success: true }, 3)).toMatchObject({ status: "completed", credits: 3, billingBasis: "tariff_estimate" })
})

it("caps report parsing and reserves before dispatch while unknown outcomes keep their hold", async () => {
  vi.stubEnv("OPENER_DATABASE_URL", "")
  vi.stubEnv("OPENER_USAGE_DB", ":memory:")
  vi.stubEnv("FIRECRAWL_API_KEY", "fixture")
  vi.stubEnv("FIRECRAWL_CREDIT_INR", "1")
  vi.stubEnv("OPENER_MAX_WORKFLOW_INR", "3")
  const fetch = vi.fn().mockResolvedValue(Response.json({ success: false, jobId: "pending" }, { status: 504 }))
  vi.stubGlobal("fetch", fetch)
  const db = usageLedger()
  const workflow = await db.start("research", true)
  const body = firecrawlScrapeOptions("https://example.com/report.pdf", 1000, true)
  expect(body.parsers).toEqual([{ type: "pdf", maxPages: reportPdfPageLimit }])
  expect(firecrawlScrapeOptions("https://example.com", 1000).parsers).toEqual([])
  await expect(withUsage(workflow, "revenue", () => requestFirecrawl({
    operation: "revenue_pdf", ceiling: reportPdfPageLimit, body, signal: new AbortController().signal, tariff: () => undefined,
  }))).rejects.toThrow(/budget/)
  expect(fetch).not.toHaveBeenCalled()
  await expect(withUsage(workflow, "website", () => requestFirecrawl({
    operation: "scrape", ceiling: 1, body, signal: new AbortController().signal, tariff: () => undefined,
  }))).rejects.toThrow(/unavailable/)
  expect(await db.summary()).toMatchObject({ held: 1, uncertain: 1, spent: 0 })
  if (db instanceof UsageLedger) db.close()
})
