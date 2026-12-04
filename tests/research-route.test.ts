import { expect, it, vi } from "vitest"
import { POST } from "../app/api/research/route"

const fixtures = vi.hoisted(() => ({
  cached: true,
  start: vi.fn().mockResolvedValue("workflow"),
  catalog: vi.fn().mockRejectedValue(new Error("catalog unavailable")),
  model: vi.fn(),
  revenue: vi.fn().mockRejectedValue(new Error("revenue unavailable")),
  persisted: vi.fn().mockResolvedValue(undefined),
  source: { id: "source", index: 1, url: "https://example.com/", cacheHit: true,
    provider: "direct", title: "Example", excerpt: "", favicon: "", content: "Published website evidence." },
}))

vi.mock("@/lib/usage", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/usage")>(),
  usageLedger: () => ({ start: fixtures.start, finish: async () => undefined }),
  withUsage: (_id: string, _stage: string, run: () => unknown) => run(),
  withContactBudget: (_maximum: number, run: () => unknown) => run(),
}))
vi.mock("@/lib/inference", () => ({
  assertCloudModel: fixtures.catalog, synthesizeResearch: fixtures.model, compressEvidence: (pages: unknown) => pages,
  InferenceError: class extends Error {},
}))
vi.mock("@/lib/extraction", () => ({
  researchWebsite: async (_url: string, _signal: AbortSignal, emit: (source: unknown) => void) => {
    emit(fixtures.source)
    return { pages: [fixtures.source], homepage: fixtures.source.url, contactLinks: [], revenueLinks: [] }
  },
}))
vi.mock("@/lib/contact-discovery", () => ({
  discoverRecipient: vi.fn().mockRejectedValue(new Error("contact unavailable")), attachVerification: async (value: unknown) => value,
}))
vi.mock("@/lib/revenue", () => ({ researchRevenue: fixtures.revenue }))
vi.mock("@/lib/research-store", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/research-store")>(),
  ResearchCache: class {
    async get() {
      return fixtures.cached ? { data: { companyName: "Example", opener: ["first", "second", "third"] }, usage: { model: "recorded-model" } } : undefined
    }
    async set() {}
  },
  saveResearch: async () => undefined,
  saveSupplement: async (_id: string, _origin: string, kind: string, value: unknown) => kind === "contact"
    ? { founder: { name: "Maya Patel" }, recipient: null, freshness: "stale" } : value,
  saveWorkflowStages: fixtures.persisted,
  pruneResearchData: async () => undefined,
}))

async function events() {
  const request = new Request("http://localhost/api/research", {
    method: "POST", body: JSON.stringify({ url: "https://example.com" }),
    headers: { "Content-Type": "application/json" },
  }) as Parameters<typeof POST>[0]
  const response = await POST(request)
  return (await response.text()).split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)))
}

it("serves a cached draft during catalog failure and persists partial supplementary outcomes", async () => {
  const warm = await events()
  expect(warm).toContainEqual(expect.objectContaining({ type: "complete", result: expect.objectContaining({ cached: true }) }))
  expect(warm).toContainEqual(expect.objectContaining({ type: "stage", stage: "founder", state: "partial" }))
  expect(warm).toContainEqual(expect.objectContaining({ type: "stage", stage: "revenue", state: "failed" }))
  expect(warm).not.toContainEqual(expect.objectContaining({ type: "stage", stage: "opener", state: "processing" }))
  expect(fixtures.catalog).not.toHaveBeenCalled()
  expect(fixtures.persisted).toHaveBeenCalledWith("workflow", expect.objectContaining({ opener: "cached", revenue: "failed" }))

  fixtures.cached = false
  const cold = await events()
  expect(fixtures.catalog).toHaveBeenCalledTimes(1)
  expect(fixtures.model).not.toHaveBeenCalled()
  expect(cold).toContainEqual(expect.objectContaining({ type: "error" }))
  expect(cold).toContainEqual(expect.objectContaining({ type: "stage", stage: "opener", state: "failed" }))
})

it("delivers a newly generated three-line opener even when no revenue evidence is available", async () => {
  fixtures.cached = false
  fixtures.catalog.mockResolvedValueOnce(undefined)
  fixtures.model.mockResolvedValueOnce({ data: { companyName: "Example", opener: ["first", "second", "third"] }, usage: { model: "recorded-model" } })
  fixtures.revenue.mockResolvedValueOnce({ qualification: "insufficient", evidence: null, freshness: "fresh" })
  const output = await events()
  const completion = output.findIndex(event => event.type === "complete")
  const revenue = output.findIndex(event => event.type === "revenue")
  expect(completion).toBeGreaterThan(-1)
  expect(revenue).toBeGreaterThan(completion)
  expect(output[completion].result.research.opener).toEqual(["first", "second", "third"])
  expect(output).toContainEqual(expect.objectContaining({ type: "stage", stage: "revenue", state: "unavailable" }))
  expect(output).not.toContainEqual(expect.objectContaining({ type: "error" }))
})

it("rejects clearly unsuitable input before creating a billable workflow", async () => {
  fixtures.start.mockClear()
  for (const url of ["not a link", "https://bit.ly/demo", "https://linkedin.com/company/acme", "https://acme.com/report.pdf", "http://127.0.0.1"]) {
    const request = new Request("http://localhost/api/research", {
      method: "POST", body: JSON.stringify({ url }), headers: { "Content-Type": "application/json" },
    }) as Parameters<typeof POST>[0]
    expect((await POST(request)).status).toBe(400)
  }
  expect(fixtures.start).not.toHaveBeenCalled()
})
