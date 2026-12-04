import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { freshMailbox, readMailboxVerdict, verifyHunterMailbox } from "../lib/mailbox"
import { usageLedger } from "../lib/usage"

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

it("reuses a normalized fresh verdict and preserves the original dates after an expired refresh fails", async () => {
  vi.stubEnv("OPENER_DATABASE_URL", "")
  vi.stubEnv("OPENER_USAGE_DB", ":memory:")
  vi.stubEnv("HUNTER_CREDIT_INR", "2")
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: { email: "person@example.com", status: "accept_all", accept_all: true } }))
    .mockResolvedValueOnce(Response.json({ error: "outage" }, { status: 503 }))
  vi.stubGlobal("fetch", fetch)
  const directory = await mkdtemp(path.join(tmpdir(), "opener-mailbox-"))
  let time = Date.parse("2026-12-01T10:00:00Z")
  const options = { directory, now: () => time }
  try {
    const cold = await verifyHunterMailbox(" Person@Example.com ", "test", options)
    expect(cold).toMatchObject({ cached: false, verdict: { status: "catch_all", providerStatus: "accept_all", catchAll: true } })
    time += 86_400_000
    const warm = await verifyHunterMailbox("person@example.com", "test", options)
    expect(warm).toEqual({ verdict: cold.verdict, cached: true })
    expect(fetch).toHaveBeenCalledTimes(1)
    time += 30 * 86_400_000
    const stale = await verifyHunterMailbox("person@example.com", "test", options)
    expect(stale).toMatchObject({ verdict: cold.verdict, refreshFailed: true })
    expect(freshMailbox(stale.verdict, time)).toBe(false)
    expect(await readMailboxVerdict("person@example.com")).toEqual(cold.verdict)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(await usageLedger().summary()).toMatchObject({ spent: 1, held: 1, uncertain: 1 })
  } finally { await rm(directory, { recursive: true, force: true }) }
})
