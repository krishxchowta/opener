import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { discoverRecipient } from "../lib/contact-discovery"
import { analyzeFounderEvidence, deterministicFounderClaims, type EvidencePage } from "../lib/contact-evidence"
import { extractYcContactProfile, readOfficialContactPage, readYcContactProfile } from "../lib/extraction"
import { preserveContactEvidence } from "../lib/evidence-preservation"
import { readCompanyContact } from "../lib/research-store"
import { routeFounderSources } from "../lib/research-sources"
import { researchRevenue } from "../lib/revenue"
import { usageLedger, withContactBudget, withUsage } from "../lib/usage"
import type { ContactPolicy } from "../lib/contact-types"
import type { SourcePage } from "../lib/types"

vi.mock("node:dns/promises", async original => ({
  ...await original<typeof import("node:dns/promises")>(),
  Resolver: class { async resolveMx() { return [{ exchange: "mx.example.test" }] } cancel() {} },
}))
vi.mock("../lib/extraction", async original => ({
  ...await original<typeof import("../lib/extraction")>(),
  readOfficialContactPage: vi.fn().mockRejectedValue(new Error("No page")),
  readYcContactProfile: vi.fn(),
}))
vi.mock("../lib/research-store", async original => ({
  ...await original<typeof import("../lib/research-store")>(),
  readCompanyContact: vi.fn(),
}))

const yc = "https://www.ycombinator.com/companies/acme"
const stamp = new Date().toISOString()
const sample = (website: string, name = "Acme") => `
  <meta property="og:title" content="${name}: Billing software | Y Combinator">
  <main>
    <div><nav><a href="/companies/acme">Company</a></nav>
      <a href="https://${website}" target="_blank">${website}</a>
    </div>
    <p>Acme offers billing for developers. Acme founder reported $28k MRR on ${stamp.slice(0, 10)}.</p>
    <div>Founders</div>
    <div>
      <div><a href="/founders/maya-patel">Maya Patel</a><div>Co-founder/CEO</div></div>
      <div><a href="/founders/arjun-rao">Arjun Rao</a><div>Co-founder</div></div>
      <a href="https://github.com/acme-labs">GitHub</a>
    </div>
    <p>Maya Patel, co-founder: <a href="mailto:maya.patel@${website}">maya.patel@${website}</a></p>
    <p>hello@${website}</p>
    <footer><p>Unrelated Person — Founder/CEO</p></footer>
  </main>
`
function site(domain: string, content: string, links: string[] = []): SourcePage {
  return { id: domain, index: 1, url: `https://${domain}/team`, title: "Acme", content, links, excerpt: "", favicon: "",
    provider: "direct", cacheHit: false, retrievedAt: stamp }
}

const fetch = vi.fn()
beforeEach(() => {
  vi.stubEnv("OPENER_DATABASE_URL", "")
  vi.stubEnv("OPENER_USAGE_DB", ":memory:")
  vi.stubEnv("FIRECRAWL_API_KEY", "fixture")
  vi.stubEnv("FIRECRAWL_CREDIT_INR", "0.38")
  vi.stubEnv("HUNTER_API_KEY", "")
  vi.stubGlobal("fetch", fetch)
  fetch.mockReset()
  vi.mocked(readOfficialContactPage).mockReset().mockRejectedValue(new Error("No page"))
  vi.mocked(readCompanyContact).mockReset().mockResolvedValue(undefined)
  vi.mocked(readYcContactProfile).mockReset()
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

async function run(domain: string, content: string, policy: ContactPolicy = "standard", links: string[] = [], budget?: number, company = "Acme") {
  const workflow = await usageLedger().start("research", true)
  const activity = vi.fn()
  const evidence = vi.fn()
  try {
    const result = await withUsage(workflow, "founder", () => withContactBudget(budget, () => discoverRecipient({
      homepage: `https://${domain}`, company, contactLinks: [], pages: [site(domain, content, links)],
      signal: new AbortController().signal, provider: "aicredits", policy, onStage: activity, onEvidence: evidence,
    })))
    return { result, activity, evidence }
  } finally { await usageLedger().finish(workflow, "completed") }
}

it("routes by evidence, deduplicates URLs, and rejects untrusted YC-lookalike URLs", () => {
  const linked = routeFounderSources([{ content: "Backed by Techstars", links: [yc, yc + "?from=home", "https://ycombinator.com.evil.test/companies/acme"] }], "example.in")
  expect(linked.choices[0]).toMatchObject({ source: { id: "yc" }, profile: yc })
  expect(linked.choices[1]).toMatchObject({ source: { id: "techstars" } })
  const bootstrap = routeFounderSources([{ content: "Bootstrapped and profitable SaaS", links: [] }], "example.com")
  expect(bootstrap.choices[0].source.id).toBe("starter-story")
  const india = routeFounderSources([{ content: "Headquartered in India", links: [] }], "example.com")
  expect(india.choices[0].source.id).toBe("yourstory")
  vi.stubEnv("OPENER_DISABLED_RESEARCH_SOURCES", "yc,techstars")
  expect(routeFounderSources([{ content: "Backed by Techstars", links: [yc] }], "example.com").choices).toEqual([])
})

it("confirms official founders, retains alternatives, and separates non-founder roles", async () => {
  const domain = "p3-official.example.test"
  const { result } = await run(domain, `Arjun Rao — Co-founder of Acme
Maya Patel — Co-founder/CEO of Acme
Diana House — CEO of Acme
John Trout — Investor
Emma Cook — Employee
Julie Cole — Advisor
Contact: hello@${domain}`, "enhanced", [yc])
  expect(result.founder).toMatchObject({ name: "Maya Patel", classification: "confirmed", role: "Co-founder and CEO" })
  expect(result.founderResearch?.candidates).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: "Arjun Rao", classification: "confirmed", role: "co-founder" }),
    expect.objectContaining({ name: "Diana House", classification: "unconfirmed", role: "non-founder-ceo" }),
    expect.objectContaining({ name: "John Trout", role: "investor" }),
    expect.objectContaining({ name: "Julie Cole", role: "advisor" }),
    expect.objectContaining({ name: "Emma Cook", role: "employee" }),
  ]))
  expect(result.recipient?.kind).toBe("company")
  expect(fetch).not.toHaveBeenCalled()
  expect(readYcContactProfile).not.toHaveBeenCalled()
})

it("uses a linked YC profile once, reuses its email and revenue evidence, and stops before paid discovery", async () => {
  const domain = "p3-yc.example.test"
  const page = extractYcContactProfile(sample(domain), new URL(yc))!
  expect(page.founderCards).toEqual(["Maya Patel — Co-founder/CEO", "Arjun Rao — Co-founder"])
  vi.mocked(readYcContactProfile).mockImplementation(async (_url, _signal, onDispatch, cacheOnly) => {
    if (!cacheOnly) onDispatch?.()
    return { page, cached: Boolean(cacheOnly), retrievedAt: stamp }
  })
  const first = await run(domain, "Billing tools", "enhanced", [yc])
  expect(first.result.founder).toMatchObject({ name: "Maya Patel", classification: "confirmed" })
  expect(first.result.recipient).toMatchObject({ email: `maya.patel@${domain}`, verification: "unverified" })
  expect(first.result.companyFallback).toBeNull()
  expect(first.result.founderResearch).toMatchObject({
    affiliations: [{ source: "yc", url: yc, retrievedAt: stamp, verification: "verified-profile" }],
    profiles: expect.arrayContaining(["https://github.com/acme-labs"]),
    decisions: [expect.objectContaining({ source: "yc", external: true, estimatedInr: 0 }), expect.objectContaining({ outcome: "skipped" })],
  })
  expect(first.activity).toHaveBeenCalledWith("founder", "processing", "Checking accelerator profile")

  expect(await researchRevenue([], [], "Acme", domain, new AbortController().signal, undefined, first.evidence.mock.calls[0][0]))
    .toMatchObject({ qualification: "within", evidence: { url: yc } })
  const warm = await run(domain, "Billing tools", "enhanced", [yc])
  expect(warm.result.founder?.retrievedAt).toBe(stamp)
  expect(warm.activity).toHaveBeenCalledWith("founder", "cached")
  expect(warm.activity.mock.calls.some(([, state]) => state === "processing")).toBe(false)
  expect(vi.mocked(readYcContactProfile).mock.calls.filter(call => !call[3])).toHaveLength(1)
  expect(fetch).not.toHaveBeenCalled()
})

it("rejects an accelerator entry with the wrong company name or website", async () => {
  fetch.mockImplementation(async () => Response.json({ success: true, data: { web: [] } }))
  for (const [domain, website, name] of [
    ["p3-similar.example.test", "unrelated.example.test", "Acme"],
    ["p3-name.example.test", "p3-name.example.test", "Acme Labs"],
  ]) {
    const page = extractYcContactProfile(sample(website, name), new URL(yc))!
    vi.mocked(readYcContactProfile).mockResolvedValueOnce({ page, cached: false, retrievedAt: stamp })
    const { result } = await run(domain, "Company profile", "standard", [yc])
    expect(result.founder).toBeNull()
    expect(result.founderResearch?.affiliations).toEqual([])
  }
  expect(fetch).toHaveBeenCalledTimes(2)
})

it("requires credible independent support and preserves verifiable contradictions", () => {
  const domain = "p3-resolve.example.test"
  const companyPages: EvidencePage[] = [
    { ...site(domain, "Maya Patel — Co-founder of Acme\nMaya Patel, former co-founder of Acme, stepped down."), official: true },
    { url: "https://techcrunch.com/acme-profile", title: "Acme", content: "Sara Cole, CEO of Acme is leading the company.", official: false, links: [`https://${domain}`] },
    { url: "https://reuters.com/acme-namesake", title: "Acme Ventures", content: "Joseph Vale, founder of Acme Ventures.", official: false, links: ["https://acme-ventures.example.test"] },
  ]
  const resolved = analyzeFounderEvidence(companyPages, deterministicFounderClaims(companyPages), "Acme", domain)
  expect(resolved.ranked).toEqual([])
  expect(resolved.candidates).toMatchObject([
    { name: "Maya Patel", conflict: true, current: false, role: "former-founder" },
    { name: "Sara Cole", role: "non-founder-ceo" },
  ])
  expect(resolved.candidates[0].sources).toHaveLength(2)
})

it("uses stored founder evidence across policies and limits budgeted YC searches to one link lookup", async () => {
  const domain = "p3-funded.example.test"
  const page = extractYcContactProfile(sample(domain), new URL(yc))!
  vi.mocked(readYcContactProfile).mockResolvedValue({ page, cached: false, retrievedAt: stamp })
  fetch.mockImplementation(async () => Response.json({ success: true, creditsUsed: 2, data: { web: [{ url: yc }] } }))
  const blocked = await run(domain, "The company is backed by Y Combinator", "standard", [], 0.1)
  expect(blocked.result.founder).toBeNull()
  expect(blocked.activity).toHaveBeenCalledWith("founder", "skipped", expect.stringMatching(/budget/i))
  expect(fetch).not.toHaveBeenCalled()
  const funded = await run(domain, "The company is backed by Y Combinator", "standard")
  expect(funded.result.founder?.name).toBe("Maya Patel")
  expect(fetch).toHaveBeenCalledTimes(1)
  const body = JSON.parse(fetch.mock.calls[0][1].body)
  expect(body.query).toContain("site:ycombinator.com/companies/")
  expect(body).not.toHaveProperty("scrapeOptions")
  expect(funded.result.founderResearch?.decisions[0]).toMatchObject({ external: true, estimatedInr: 0.76 })
  vi.mocked(readCompanyContact).mockResolvedValue(funded.result)
  const crossPolicy = await run(domain, "Billing for developers", "direct-email")
  expect(crossPolicy.activity).toHaveBeenCalledWith("founder", "cached")
  expect(crossPolicy.result.recipient?.email).toBe(`maya.patel@${domain}`)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it("reports an inaccessible source and bounds the founder fallback to one search under Standard", async () => {
  vi.mocked(readYcContactProfile).mockImplementation(async (_url, _signal, onDispatch) => {
    onDispatch?.()
    throw new Error("403")
  })
  const { result, activity } = await run("p3-unavailable.example.test", "Billing", "standard", [yc])
  expect(result.founder).toBeNull()
  expect(activity.mock.calls.some(([stage, state]) => stage === "founder" && state === "failed")).toBe(true)
  expect(result.founderResearch?.decisions[0]).toMatchObject({ source: "yc", external: true, outcome: "failed" })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it("retains a stale confirmed founder after a failed refresh and never extends the evidence timestamp", async () => {
  const domain = "p3-refresh.example.test"
  const old = "2025-01-15T12:00:00.000Z"
  const previous = {
    founder: { name: "Maya Patel", confidence: "official" as const, classification: "confirmed" as const,
      retrievedAt: old, sources: [{ url: `https://${domain}/team`, title: "Team", quote: "Maya Patel — Co-founder" }] },
    recipient: null, retrievedAt: old,
  }
  vi.mocked(readCompanyContact).mockResolvedValue(previous)
  vi.mocked(readYcContactProfile).mockRejectedValueOnce(new Error("Page is offline"))
  const failed = await run(domain, "Billing tools", "standard", [yc])
  expect(failed.result.founder).toBeNull()
  expect(preserveContactEvidence(previous, failed.result)).toMatchObject({
    founder: previous.founder, freshness: "stale", retrievedAt: old,
  })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it("retains the original founder proof when an official departure rules out outreach", async () => {
  const domain = "p3-departure.example.test"
  const confirmed = await run(domain, `Maya Patel — Co-founder/CEO
Maya Patel — maya.patel@${domain}`)
  const update = await run(domain, `Maya Patel, former co-founder of Acme, stepped down.
Arjun Rao — Co-founder/CEO
Contact: hello@${domain}`)
  const preserved = preserveContactEvidence(confirmed.result, update.result)
  expect(preserved.founder?.name).toBe("Arjun Rao")
  expect(preserved.recipient?.email).toBe(`hello@${domain}`)
  expect(preserved.conflicts).toMatchObject([{ kind: "founder", previous: { name: "Maya Patel" }, incoming: { role: "former-founder" } }])
})

it("uses one regional search to corroborate a founder across independent public reports", async () => {
  const domain = "p3-press.example.test"
  fetch.mockImplementation(async () => Response.json({ success: true, creditsUsed: 4, data: { web: [
    { url: "https://yourstory.com/acme-founder", title: "Acme", markdown: `Maya Patel is the co-founder of Acme. [Company website](https://${domain})`, metadata: { publishedTime: stamp } },
    { url: "https://inc42.com/acme-founder", title: "Acme", markdown: `Maya Patel, co-founder of Acme, shared its story. https://${domain}`, metadata: { publishedTime: stamp } },
  ] } }))
  const { result } = await run(domain, `Headquartered in India. Contact: hello@${domain}`, "enhanced")
  expect(result.founder).toMatchObject({ name: "Maya Patel", classification: "corroborated" })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(JSON.parse(fetch.mock.calls[0][1].body).includeDomains).toEqual(["yourstory.com", "inc42.com", "entrackr.com"])
})

it("permits an explicit first-party former company name only when the profile links the current domain", async () => {
  const domain = "p3-renamed.example.test"
  const page = extractYcContactProfile(sample(domain, "Former Name"), new URL(yc))!
  vi.mocked(readYcContactProfile).mockResolvedValue({ page, cached: false, retrievedAt: stamp })
  const { result } = await run(domain, "Acme was previously known as Former Name.", "standard", [yc])
  expect(result.founder?.name).toBe("Maya Patel")
  expect(fetch).not.toHaveBeenCalled()
})

it("recovers Bannerbear from an old unresolved contact cache using its linked founder story", async () => {
  const domain = "www.bannerbear.com"
  const story = `https://${domain}/journey-to-10k-mrr`
  vi.mocked(readCompanyContact).mockResolvedValue({ founder: null, recipient: null, retrievedAt: stamp })
  const quote = "I'm Jon Yongfook the founder of Bannerbear."
  vi.mocked(readOfficialContactPage).mockResolvedValueOnce({
    url: story, title: "Journey to $10K MRR", content: quote, links: [], retrievedAt: stamp,
    provider: "direct", extractionCost: 0, cacheHit: false,
  })
  const found = await run(domain, "Image and video generation API.", "standard", [story], 2, "Bannerbear")
  expect(found.result.founder).toMatchObject({ name: "Jon Yongfook", classification: "confirmed", sources: [{ url: story, quote }] })
  expect(found.result.recipient).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

it("resolves a current author bio on an older article without treating ordinary authors as founders", () => {
  const pages: EvidencePage[] = [{
    url: "https://www.bannerbear.com/blog/sample", official: true, title: "Product update", publishedAt: "2019-09-01",
    content: "About the author: Jon Yongfook | Jon is the founder of Bannerbear.\nAbout the author: Nadia Green | Nadia writes about Bannerbear.",
  }]
  const result = analyzeFounderEvidence(pages, deterministicFounderClaims(pages), "Bannerbear", "bannerbear.com")
  expect(result.ranked.map(person => person.name)).toEqual(["Jon Yongfook"])
})

it("corroborates credible interviews with company anchors under Standard and avoids a paid email query", async () => {
  const domain = "p3-interview.example.test"
  fetch.mockImplementationOnce(async () => Response.json({ success: true, creditsUsed: 4, data: { web: [
    { url: "https://techcrunch.com/acme-founder", title: "Acme founder", metadata: { publishedTime: stamp },
      markdown: `Maya Patel is the founder of Acme. The software lives at https://${domain}/.` },
    { url: "https://reuters.com/acme-profile", title: "Acme interview", metadata: { publishedTime: stamp },
      markdown: `Maya Patel, founder of Acme, discussed the product at https://${domain}/.` },
  ] } }))
  const { result } = await run(domain, "Acme has billing software.", "standard", [], 2)
  expect(result.founder).toMatchObject({ name: "Maya Patel", classification: "corroborated" })
  expect(result.recipient).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it("keeps a published support inbox when the founder has no direct address", async () => {
  const domain = "official-fallback.example.test"
  const support = `https://${domain}/support`
  vi.mocked(readOfficialContactPage).mockResolvedValueOnce({
    url: support, title: "Customer support", content: `Email us: support@${domain}`, links: [],
    retrievedAt: stamp, provider: "direct", extractionCost: 0, cacheHit: false,
  })
  const { result } = await run(domain, "Maya Patel — Founder of Acme.", "standard", [support])
  expect(result.founder?.name).toBe("Maya Patel")
  expect(result.recipient).toMatchObject({ kind: "company", email: `support@${domain}`, verification: "unverified" })
  expect(result.companyFallback?.email).toBe(result.recipient?.email)
  expect(fetch).not.toHaveBeenCalled()
})
