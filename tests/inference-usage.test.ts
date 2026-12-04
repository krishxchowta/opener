import { afterEach, expect, it, vi } from "vitest"
import { createServer } from "node:http"
import { extractFounderClaims } from "../lib/inference"
import { usageLedger, withUsage } from "../lib/usage"

vi.mock("../lib/models", () => ({
  DEFAULT_AICREDITS_MODEL: "provider/test",
  DEFAULT_AICREDITS_FALLBACK_MODEL: "provider/fallback",
  getModelOption: async (id: string) => ({
    id, inputCostPerTokenInr: 0.0001, outputCostPerTokenInr: 0.0005, cachedInputCostPerTokenInr: 0.000025,
  }),
}))

afterEach(() => vi.unstubAllEnvs())

it("accounts for a rate-limited attempt and then settles the retry using provider usage", async () => {
  vi.stubEnv("OPENER_USAGE_DB", ":memory:")
  vi.stubEnv("OPENER_DATABASE_URL", "")
  vi.stubEnv("AICREDITS_API_KEY", "test-key")
  let calls = 0
  const upstream = createServer((request, response) => {
    request.resume()
    calls += 1
    response.writeHead(calls === 1 ? 429 : 200, { "Content-Type": "application/json" })
    response.end(JSON.stringify(calls === 1 ? { error: { message: "Rate limited" } } : {
      id: "completion-test", model: "provider/fallback",
      choices: [{ message: { content: '{"claims":[]}' } }],
      usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 20 } },
    }))
  })
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve))
  const address = upstream.address()
  if (address === null || typeof address === "string") throw new Error("Test server has no TCP address.")
  vi.stubEnv("AICREDITS_BASE_URL", `http://127.0.0.1:${address.port}/v1`)
  try {
    const ledger = usageLedger()
    const workflow = await ledger.start("research", true)
    const claims = await withUsage(workflow, "founder", () => extractFounderClaims(
      "Acme", "acme.test", [{ title: "About Acme", url: "https://acme.test/about", official: true, content: "Maya Patel — Co-founder" }],
      "aicredits", AbortSignal.timeout(3500),
    ))
    await ledger.finish(workflow, "completed")
    expect(claims).toEqual([])
    expect(calls).toBe(2)
    expect(await ledger.summary()).toMatchObject({ input: 100, output: 10, cached: 20, spent: 0.0135, held: 0 })
  } finally {
    upstream.closeAllConnections()
    upstream.close()
  }
})
