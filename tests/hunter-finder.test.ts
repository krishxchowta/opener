import { afterEach, expect, it, vi } from "vitest"
import { findPublishedFounderEmail, HunterPrivacyRestriction } from "../lib/hunter-finder"
import { usageLedger, withContactBudget, withUsage } from "../lib/usage"

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it("uses found-only results, rejects inferred and off-domain hits, and reuses misses without another call", async () => {
  vi.stubEnv("HUNTER_API_KEY", "fixture")
  vi.stubEnv("HUNTER_CREDIT_INR", "2.3")
  vi.stubEnv("OPENER_DATABASE_URL", "")
  vi.stubEnv("OPENER_USAGE_DB", ":memory:")
  const request = vi.fn(async (url: URL) => {
    const domain = url.searchParams.get("domain")
    const [first_name, last_name] = url.searchParams.get("full_name")!.split(" ")
    if (first_name === "Private") return Response.json({}, { status: 451 })
    if (first_name === "No") return Response.json({ data: { email: null } }, {
      headers: { "X-Credits-Used": "0", "X-Credits-Unit": "credit" },
    })
    return Response.json({ data: {
      email: `maya@${first_name === "Wrong" ? "unrelated.example" : domain}`, first_name, last_name,
      provenance: first_name === "Inferred" ? "inferred" : "found",
      sources: [{ uri: `https://${domain}/team`, still_on_page: true }],
    } })
  })
  vi.stubGlobal("fetch", request)
  const domain = "finder.example"
  const run = async (name: string) => {
    const workflow = await usageLedger().start("research", false)
    try {
      return await withUsage(workflow, "email", () => withContactBudget(3, () =>
        findPublishedFounderEmail(name, domain, new AbortController().signal)))
    } finally { await usageLedger().finish(workflow, "completed") }
  }
  expect(await run("Maya Patel")).toEqual({ email: "maya@finder.example", links: ["https://finder.example/team"] })
  expect(await run("Inferred Patel")).toBeNull()
  expect(await run("Wrong Patel")).toBeNull()
  await expect(run("Private Patel")).rejects.toBeInstanceOf(HunterPrivacyRestriction)
  expect(await run("No Result")).toBeNull()
  expect(await run("No Result")).toBeNull()
  expect(request).toHaveBeenCalledTimes(5)
  expect(request.mock.calls.every(([url]) => url.pathname === "/v2/email-finder/found")).toBe(true)
})
