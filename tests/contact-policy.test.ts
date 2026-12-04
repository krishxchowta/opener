import { afterEach, expect, it, vi } from "vitest"
import { discoverRecipient } from "../lib/contact-discovery"
import { usageLedger, withContactBudget, withUsage } from "../lib/usage"
import { readOfficialContactPage } from "../lib/extraction"
import type { ContactPolicy } from "../lib/contact-types"
import type { SourcePage } from "../lib/types"

vi.mock("node:dns/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:dns/promises")>(),
  Resolver: class { async resolveMx() { return [{ exchange: "mx.example.test" }] } cancel() {} },
}))
vi.mock("../lib/extraction", () => ({ readOfficialContactPage: vi.fn().mockRejectedValue(new Error("Page not found")) }))
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it("reuses official evidence and only dispatches the direct-email lookup when the policy warrants it", async () => {
  vi.stubEnv("OPENER_DATABASE_URL", "")
  vi.stubEnv("OPENER_USAGE_DB", ":memory:")
  vi.stubEnv("FIRECRAWL_API_KEY", "fixture")
  vi.stubEnv("FIRECRAWL_CREDIT_INR", "0.38")
  const domain = "policy.example.test"
  const home = `https://${domain}`
  const fetch = vi.fn().mockResolvedValue(Response.json({ success: true, creditsUsed: 3, data: { web: [
    { url: `${home}/founders/maya`, markdown: `Maya Patel — Co-founder, CEO — maya.patel@${domain}` },
  ] } }))
  vi.stubGlobal("fetch", fetch)
  const source: SourcePage = {
    id: "team", index: 1, url: `${home}/team`, title: "Acme team", favicon: "", excerpt: "",
    content: `Maya Patel — Co-founder, CEO\nContact us: hello@${domain}`, provider: "direct", cacheHit: false,
  }
  const run = async (policy: ContactPolicy, budget?: number, prioritizeFounderEmail?: boolean) => {
    const workflow = await usageLedger().start("research", true)
    return withUsage(workflow, "founder", () => withContactBudget(budget, () => discoverRecipient({
      homepage: home, company: "Acme", contactLinks: [source.url], pages: [source],
      signal: new AbortController().signal, provider: "aicredits", policy, prioritizeFounderEmail,
    })))
  }
  expect((await run("standard")).recipient?.kind).toBe("company")
  expect((await run("enhanced")).recipient?.kind).toBe("company")
  expect(await run("direct-email", 0.5)).toMatchObject({ recipient: { kind: "company" } })
  expect(fetch).not.toHaveBeenCalled()
  expect((await run("standard", 2, true)).recipient?.kind).toBe("founder")
  expect((await run("standard", 2, true)).recipient?.kind).toBe("founder")
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(readOfficialContactPage).not.toHaveBeenCalledWith(new URL(source.url), expect.anything())
  expect(await usageLedger().summary()).toMatchObject({ spent: 1.14 })
})
