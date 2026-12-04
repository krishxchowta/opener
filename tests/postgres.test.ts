import { reservePublicHunterCredits } from "../lib/hunter"
import { checkDemoQuota } from "../lib/public-demo"
import { randomUUID } from "node:crypto"
import { expect, it, vi } from "vitest"
import { database } from "../lib/database"
import { PostgresUsageLedger } from "../lib/postgres-usage"
import { BudgetError, ResearchBusyError, withUsage } from "../lib/usage"
import { readCompanyContact, readCompanyRevenue, ResearchCache, saveResearch, saveSupplement } from "../lib/research-store"
import { verifyHunterMailbox } from "../lib/mailbox"
import type { WorkflowResult } from "../lib/types"
import { planResearchSearch, readSharedSearchEvidence, searchResearchEvidence } from "../lib/research-search"
import { qualifyRevenue } from "../lib/revenue"
import type { ContactDiscovery } from "../lib/contact-types"

const testUrl = process.env.OPENER_TEST_DATABASE_URL

it.skipIf(!testUrl)("persists research data, enforces concurrent limits, and records 1,000 PostgreSQL workflows", async () => {
  if (!testUrl || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(testUrl).hostname)) throw new Error("Use an isolated local test database.")
  vi.stubEnv("OPENER_DATABASE_URL", testUrl)
  vi.stubEnv("OPENER_DATABASE_CA", "")
  const pool = database()!
  try {
    const publicHunter = await Promise.allSettled(Array.from({ length: 21 }, () => reservePublicHunterCredits(0.5)))
    expect(publicHunter.filter(attempt => attempt.status === "fulfilled")).toHaveLength(20)
    expect(publicHunter.find(attempt => attempt.status === "rejected")).toMatchObject({
      reason: expect.objectContaining({ message: expect.stringContaining("10-credit") }),
    })
    const successfulReservation = publicHunter.find(attempt => attempt.status === "fulfilled")
    if (successfulReservation?.status !== "fulfilled") throw new Error("Expected a Hunter allowance reservation.")
    await Promise.all([successfulReservation.value(), successfulReservation.value()])
    await expect(reservePublicHunterCredits(0.5)).resolves.toBeTypeOf("function")
    await expect(reservePublicHunterCredits(0.5)).rejects.toThrow(/10-credit/)
    const ledger = new PostgresUsageLedger(pool, { period: 1, workflow: 0.8, calls: 1 })
    const key = randomUUID()
    const duplicate = await Promise.allSettled([ledger.start("research", true, key), ledger.start("research", true, key)])
    expect(duplicate.filter(item => item.status === "fulfilled")).toHaveLength(1)
    expect(duplicate.find(item => item.status === "rejected")).toMatchObject({ reason: expect.any(ResearchBusyError) })
    const a = (duplicate.find(item => item.status === "fulfilled") as PromiseFulfilledResult<string>).value
    const b = await ledger.start("research", true)
    const request = { provider: "aicredits", stage: "opener" as const, ai: true, ceiling: 0.7 }
    const competing = await Promise.allSettled([ledger.reserve(a, request), ledger.reserve(b, request)])
    const winner = competing.findIndex(item => item.status === "fulfilled")
    const settle = (competing[winner] as PromiseFulfilledResult<Awaited<ReturnType<typeof ledger.reserve>>>).value
    expect(competing[1 - winner]).toMatchObject({ reason: expect.any(BudgetError) })
    expect((await ledger.summary()).held).toBe(0.7)
    await Promise.all([settle({ estimate: 0.11, input: 80, output: 40 }), settle({ estimate: 0.11, input: 80, output: 40 })])
    await expect(ledger.reserve([a, b][winner], { ...request, ceiling: 0 })).rejects.toThrow(/model call limit/)
    await ledger.finish(a, "completed")
    await ledger.finish(b, "failed")
    expect(await ledger.summary()).toMatchObject({ spent: 0.11, held: 0, inference: 0.11, input: 80, output: 40 })

    const cache = new ResearchCache<{ body: string }>("page", 10, 60_000)
    const key2 = randomUUID()
    const value = { body: "Grounding evidence" }
    await cache.set(key2, value)
    expect(await new ResearchCache("page", 10, 60_000).get(key2)).toEqual(value)
    await cache.set(key2, value, 1)
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(await cache.get(key2)).toBeUndefined()
    expect(await cache.getEntry(key2, 1000)).toMatchObject({ stale: true, value })

    const begin = performance.now()
    let count = 0
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let index = 0; index < 250; index++) {
        const id = await ledger.start("research", false)
        const settle = await ledger.reserve(id, { provider: "ollama", stage: "opener", ai: true, ceiling: 0 })
        await settle({ actual: 0, input: 300, output: 100 })
        await ledger.finish(id, "completed")
        count++
      }
    }))
    console.info(`Recorded ${count} synthetic workflows in ${Math.round(performance.now() - begin)} ms on local PostgreSQL.`)
    expect(await ledger.summary()).toMatchObject({ spent: 0.11, held: 0, completed: 1001, input: 300080, output: 100040 })

    vi.stubEnv("HUNTER_CREDIT_INR", "1")
    const fetch = vi.fn().mockResolvedValue(Response.json({
      data: { email: "person@example.com", status: "valid", accept_all: false, smtp_check: true, block: false },
    }))
    vi.stubGlobal("fetch", fetch)
    const verified = await verifyHunterMailbox("Person@Example.com", "test-key")
    const warm = await verifyHunterMailbox("person@example.com", "test-key")
    expect(verified.verdict?.status).toBe("valid")
    expect(warm).toEqual({ verdict: verified.verdict, cached: true })
    expect(fetch).toHaveBeenCalledTimes(1)
    const { rows: [record] } = await pool.query(`select v.provider_status,v.workflow,v.credits::float8,u.operation
      from opener.mailbox_verdicts v join opener.usage u on u.workflow=v.workflow where v.email='person@example.com'`)
    expect(record).toMatchObject({ provider_status: "valid", workflow: expect.any(String), credits: 0.5, operation: "email_verifier" })
    expect(await ledger.summary()).toMatchObject({ spent: 0.61, held: 0 })

    const legacyPlan = planResearchSearch("contact", "Example", "example.com", { founder: "Maya Patel" })
    const legacyPage = { url: "https://example.com/contact", title: "Official contact", content: "Maya Patel, founder", official: true }
    await new ResearchCache("search", 10, 60_000).set(`phase3:example.com::${legacyPlan.legacyQuery}`, [legacyPage])
    expect(await searchResearchEvidence(legacyPlan, new AbortController().signal, { allowPaid: false }))
      .toMatchObject([{ ...legacyPage, freshness: "cached" }])
    expect(fetch).toHaveBeenCalledTimes(1)

    vi.stubEnv("FIRECRAWL_API_KEY", "fixture")
    vi.stubEnv("FIRECRAWL_CREDIT_INR", "0.05")
    fetch.mockResolvedValueOnce(Response.json({ success: true, creditsUsed: 3, data: { web: [{
      url: "https://example.com/public-revenue?utm_campaign=fixture", title: "Example public revenue disclosure",
      markdown: "Example reported $25k MRR on its official dashboard.",
    }] } }))
    const searchRun = await ledger.start("research", true)
    const plan = planResearchSearch("revenue", "Example", "example.com")
    expect(await withUsage(searchRun, "revenue", () => searchResearchEvidence(plan, new AbortController().signal)))
      .toMatchObject([{ url: "https://example.com/public-revenue", categories: ["revenue"] }])
    expect(await readSharedSearchEvidence("example.com")).toMatchObject([{
      url: "https://example.com/public-revenue", freshness: "cached", identityAnchors: ["example.com"],
      provenance: [{ provider: "firecrawl", purpose: "revenue" }],
    }])
    expect(await searchResearchEvidence(plan, new AbortController().signal, { allowPaid: false })).toHaveLength(1)
    expect(fetch).toHaveBeenCalledTimes(2)
    await ledger.finish(searchRun, "completed")
    expect(await ledger.summary()).toMatchObject({ spent: 0.76, held: 0 })

    const origin = "https://example.com"
    const draft: WorkflowResult = {
      research: { companyName: "Example", summary: "Original profile", product: "Website tools", customers: "Teams",
        businessModel: "Subscription", confidence: "high", opener: ["First.", "Second.", "Third."], angle: "", signals: [], citations: [] },
      sources: [], metrics: { inputTokens: 0, outputTokens: 0, totalTokens: 0, inferenceCalls: 0,
        model: "fixture", estimatedInferenceCostInr: 0, reportedInferenceCostInr: null, extractionCost: 0, latencyMs: 1, pagesResearched: 0, cacheHits: 0 },
    }
    await saveResearch(a, origin, draft)
    await saveResearch(b, origin, { ...draft, cached: true, research: { ...draft.research, summary: "Cached profile" } })
    const contact: ContactDiscovery = { founder: { name: "Maya Patel", confidence: "corroborated",
      sources: [{ url: origin, title: "About", quote: "Maya Patel, co-founder" }] }, recipient: null,
      founderResearch: {
        domain: "example.com", classification: "confirmed",
        candidates: [{ name: "Maya Patel", role: "co-founder", classification: "confirmed", current: true, conflict: false,
          sources: [{ url: origin, title: "About", quote: "Maya Patel, co-founder", retrievedAt: "2026-11-01T00:00:00.000Z" }] }],
        affiliations: [], profiles: [],
        decisions: [{ source: "further-founder-search", reason: "Official site provided sufficient proof", external: false,
          cached: false, outcome: "skipped", estimatedInr: 0 }],
      } }

    await saveSupplement(a, origin, "contact", contact)
    expect(await readCompanyContact(origin)).toMatchObject(contact)
    expect(await saveSupplement(b, origin, "contact", { founder: null, recipient: null })).toMatchObject({
      founder: contact.founder, freshness: "stale",
    })
    expect(await readCompanyContact(origin)).toMatchObject({ founderResearch: contact.founderResearch })
    const workflow = await pool.query("select result->'contact'->'founderResearch' as evidence from opener.workflows where id=$1", [b])
    expect(workflow.rows[0].evidence).toEqual(contact.founderResearch)
    const date = new Date().toISOString()
    const revenue = qualifyRevenue([{ url: origin, title: "Revenue disclosure", content: "Example reports $24k MRR.",
      official: true, publishedAt: date, retrievedAt: date }], "Example", "example.com")
    expect(revenue).toMatchObject({ qualification: "within", evidence: { measurement: "mrr", classification: "officially disclosed" } })
    await saveSupplement(a, origin, "revenue", revenue)
    expect(await readCompanyRevenue(origin)).toMatchObject({ observations: [{ amount: 24000, eligibility: "current" }] })
    await saveSupplement(b, origin, "revenue", { qualification: "insufficient", evidence: null, observations: [], researchIssue: "unavailable" })
    expect(await readCompanyRevenue(origin)).toMatchObject({
      qualification: "insufficient", freshness: "stale", evidence: { amount: 24000, retrievedAt: date },
      observations: [{ measurement: "mrr" }],
    })
    const storedResult = await pool.query("select result->'revenue' as evidence from opener.workflows where id=$1", [b])
    expect(storedResult.rows[0].evidence).toMatchObject({ qualification: "insufficient", evidence: { amount: 24000 } })
    const { rows: [company] } = await pool.query("select profile,contact from opener.companies where origin=$1", [origin])
    expect(company).toMatchObject({ profile: { summary: "Original profile" }, contact: { founder: contact.founder } })
    vi.stubEnv("OPENER_PUBLIC_DEMO", "1")
    vi.stubEnv("OPENER_DEMO_SECRET", randomUUID() + randomUUID())
    vi.stubEnv("OPENER_DEMO_CLIENT_LIMIT", "2")
    const quota = () => checkDemoQuota(new Request("https://opener.example/api/research"))
    const burst = await Promise.all([quota(), quota(), quota(), quota()])
    expect(burst.filter(result => result === undefined)).toHaveLength(2)
    expect(burst.filter(result => result?.status === 429)).toHaveLength(2)
  } finally {
    await pool.end()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
}, 60_000)
