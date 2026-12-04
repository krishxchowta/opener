import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { issueHunterGrant, resolveHunterGrant, runBudgetedHunterCheck } from "../lib/hunter"

const directories: string[] = []
const key = "local-test-key"
const email = "contact@example.com"
const now = new Date("2026-12-03T08:00:00Z")

async function testDirectory() {
  const directory = await mkdtemp(path.join(tmpdir(), "opener-hunter-test-"))
  directories.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe("Hunter credit guard", () => {
  it("rejects unsigned, tampered, and expired address grants", () => {
    const token = issueHunterGrant(email, key, now.getTime())!
    const [payload, signature] = token.split(".")
    expect(resolveHunterGrant(token, key, now.getTime())).toBe(email)
    expect(resolveHunterGrant(`${payload}X.${signature}`, key, now.getTime())).toBeNull()
    expect(resolveHunterGrant(token, "different-key", now.getTime())).toBeNull()
    expect(resolveHunterGrant(token, key, now.getTime() + 86_400_000)).toBeNull()
  })

  it("limits checks across concurrent requests and reuses the stored result", async () => {
    const directory = await testDirectory()
    const check = vi.fn(async () => "valid" as const)
    const options = { directory, key, email, now, check }
    await Promise.all([runBudgetedHunterCheck(options), runBudgetedHunterCheck({ ...options, email: "other@example.com" })])
    expect(check).toHaveBeenCalledTimes(1)
    const outcomes = await Promise.all([runBudgetedHunterCheck(options), runBudgetedHunterCheck({ ...options, email: "other@example.com" })])
    expect(outcomes).toContainEqual({ status: "valid", cached: true })
    expect(outcomes).toContainEqual({ blocked: "daily_limit" })
    expect(check).toHaveBeenCalledTimes(1)
  })

  it("keeps an inconclusive attempt reserved until the next UTC day", async () => {
    const directory = await testDirectory()
    const check = vi.fn(async () => { throw new Error("timed out") })
    const options = { directory, key, email, now, check }
    expect(await runBudgetedHunterCheck(options)).toEqual({ status: "unknown", cached: false })
    expect(await runBudgetedHunterCheck(options)).toEqual({ status: "unknown", cached: true })
    expect(check).toHaveBeenCalledTimes(1)
    await runBudgetedHunterCheck({ ...options, now: new Date("2026-12-04T00:00:00Z") })
    expect(check).toHaveBeenCalledTimes(2)
  })
})
