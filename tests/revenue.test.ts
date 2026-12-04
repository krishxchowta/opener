import { describe, expect, it } from "vitest"
import { qualifyRevenue } from "../lib/revenue"

const now = Date.parse("2026-12-03T12:00:00Z")
const page = (content: string, publishedAt?: string) => ({ content, publishedAt, url: "https://example.com/disclosure", title: "Example disclosure", official: true })
const qualify = (pages: ReturnType<typeof page>[]) => qualifyRevenue(pages, "Example", "example.com", now)

describe("revenue qualification", () => {
  it.each([[120_000, 10_000], [360_000, 30_000], [600_000, 50_000]])("normalizes USD ARR %i to %i monthly", (year, month) => {
    const result = qualify([page(`Example reached $${year.toLocaleString("en-US")} ARR.`, "2026-10-10")])
    expect(result).toMatchObject({ qualification: "within", evidence: { amount: year, currency: "USD", period: "annual", metric: "recurring", monthlyUsd: month } })
  })

  it("does not treat funding, GMV, forecasts or prices as revenue", () => {
    expect(qualify([page("We raised $360,000 in funding.\nWe project $25k MRR.\nGMV is $600k per year.\nPlans start at $20 per month.", "2026-10-10")]))
      .toEqual({ qualification: "insufficient", evidence: null })
  })

  it("labels historic, undated and estimated figures without qualifying on them", () => {
    expect(qualify([page("Example posted $360k ARR in 2022.", "2026-10-10")]))
      .toMatchObject({ qualification: "insufficient", evidence: { reportedAt: "2022", monthlyUsd: 30_000 } })
    expect(qualify([page("Example is at $20k MRR.")]).qualification).toBe("insufficient")
    expect(qualify([page("Estimated MRR is $20k.", "2026-10-10")])).toMatchObject({
      qualification: "insufficient", evidence: { basis: "third-party estimate", monthlyUsd: 20_000 },
    })
  })

  it("keeps contradictory same-period figures and unknown exchange rates from qualifying a company", () => {
    expect(qualify([page("Example reports $20k MRR.\nExample disclosed $40k MRR.", "2026-10-10")]).qualification).toBe("insufficient")
    expect(qualify([page("Example reports €30k monthly revenue.", "2026-10-10")]))
      .toMatchObject({ qualification: "insufficient", evidence: { currency: "EUR", monthlyUsd: null } })
  })
})
