import { afterEach, expect, it, vi } from "vitest"
import { acceptsDemoRefineGrant, issueDemoRefineGrant, mayReadOperations, readJson, sameOrigin } from "../lib/public-demo"
import { GET as usage } from "../app/api/usage/route"
import { POST as research } from "../app/api/research/route"
import type { NextRequest } from "next/server"

afterEach(() => vi.unstubAllEnvs())
const request = (body: string, headers: Record<string, string> = {}) => new Request("https://opener.example/api/research", {
  method: "POST", body, headers: { "Content-Type": "application/json", ...headers },
})

it("protects global usage and independently rejects elevated demo contact policy", async () => {
  vi.stubEnv("OPENER_PUBLIC_DEMO", "1")
  vi.stubEnv("OPENER_ADMIN_TOKEN", "a".repeat(40))
  expect((await usage(new Request("https://opener.example/api/usage"))).status).toBe(403)
  expect(mayReadOperations(new Request("https://opener.example/api/usage", { headers: { Authorization: `Bearer ${"a".repeat(40)}` } }))).toBe(true)
  expect(mayReadOperations(new Request("https://opener.example/api/usage", { headers: { Authorization: `Bearer ${"b".repeat(40)}` } }))).toBe(false)
  const enhanced = request(JSON.stringify({ url: "https://example.com", contactPolicy: "enhanced" }))
  expect((await research(enhanced as NextRequest)).status).toBe(403)
})

it("requires durable quota storage before research can start", async () => {
  vi.stubEnv("OPENER_PUBLIC_DEMO", "1")
  vi.stubEnv("OPENER_DEMO_SECRET", "b".repeat(40))
  vi.stubEnv("OPENER_DATABASE_URL", "")
  expect((await research(request('{"url":"https://example.com"}') as NextRequest)).status).toBe(503)
})

it("binds public refinements to the sources served for that draft", () => {
  vi.stubEnv("OPENER_PUBLIC_DEMO", "1")
  vi.stubEnv("OPENER_DEMO_SECRET", "c".repeat(40))
  const sources = [{ id: "one", url: "https://example.com", content: "Published example." }]
  const grant = issueDemoRefineGrant(sources)
  expect(acceptsDemoRefineGrant(grant, sources)).toBe(true)
  expect(acceptsDemoRefineGrant(grant, [{ ...sources[0], content: "Changed data" }])).toBe(false)
  expect(acceptsDemoRefineGrant(undefined, sources)).toBe(false)
})

it("bounds untrusted JSON and rejects cross-site origins", async () => {
  await expect(readJson(request("a".repeat(20)), 8)).rejects.toMatchObject({ status: 413 })
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(20)); controller.close() } })
  const streamed = new Request("https://opener.example/api/research", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: stream, ...{ duplex: "half" },
  })
  await expect(readJson(streamed, 8)).rejects.toMatchObject({ status: 413 })
  expect(sameOrigin(request("{}", { origin: "https://elsewhere.example" }))).toBe(false)
  expect(sameOrigin(request("{}", { origin: "https://opener.example" }))).toBe(true)
})
