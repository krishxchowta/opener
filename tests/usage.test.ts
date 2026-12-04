import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { BudgetError, UsageLedger } from "../lib/usage"

describe("persistent usage and budget enforcement", () => {
  it("reserves across database connections, reconciles once, and survives a restart", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "opener-usage-"))
    const file = path.join(directory, "usage.sqlite")
    const limits = { period: 1, workflow: 0.75, calls: 2 }
    const first = new UsageLedger(file, limits)
    const second = new UsageLedger(file, limits)
    try {
      const a = first.start("research", true)
      const b = second.start("research", true)
      const settleA = first.reserve(a, { provider: "aicredits", model: "model-a", stage: "opener", ai: true, ceiling: 0.65 })
      expect(() => second.reserve(b, { provider: "firecrawl", stage: "revenue", ceiling: 0.4 })).toThrow(BudgetError)
      settleA({ input: 100, output: 50, cached: 20, estimate: 0.12 })
      settleA({ actual: 0.65, input: 1000 })
      const settleB = second.reserve(b, { provider: "firecrawl", stage: "revenue", ceiling: 0.4 })
      settleB({ credits: 1, estimate: 0.38 })
      first.finish(a, "completed")
      second.finish(b, "failed")
      const reopened = new UsageLedger(file, limits)
      try {
        expect(reopened.summary()).toMatchObject({
          spent: 0.5, remaining: 0.5, held: 0, inference: 0.12, other: 0.38,
          input: 100, output: 50, cached: 20, completed: 1, attempted: 2, average: 0.12, latest: 0.12,
          stages: [{ stage: "revenue", cost: 0.38 }, { stage: "opener", cost: 0.12 }],
        })
      } finally { reopened.close() }
    } finally {
      second.close()
      first.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("includes failed inference attempts, enforces call limits and retains ambiguous reservations", () => {
    const ledger = new UsageLedger(":memory:", { period: 2, workflow: 1, calls: 2 })
    try {
      const workflow = ledger.start("research", true)
      const request = { provider: "aicredits", stage: "opener" as const, ai: true, ceiling: 0.55 }
      ledger.reserve(workflow, request)({ status: "failed", estimate: 0.35, input: 400, output: 150 })
      ledger.reserve(workflow, request)({ status: "uncertain" })
      expect(() => ledger.reserve(workflow, { ...request, ceiling: 0 })).toThrow(/model call limit/)
      expect(() => ledger.reserve(workflow, { provider: "firecrawl", stage: "email", ceiling: 0.11 })).toThrow(BudgetError)
      expect(ledger.summary()).toMatchObject({ spent: 0.35, held: 0.55, uncertain: 1, completed: 0, input: 400, output: 150 })
    } finally { ledger.close() }
  })
})
