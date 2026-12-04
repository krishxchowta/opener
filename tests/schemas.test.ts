import { describe, expect, it } from "vitest"
import { researchResultSchema } from "../lib/schemas"

const base = {
  companyName: "Example",
  summary: "A software product.",
  product: "A planning tool.",
  customers: "Small teams.",
  businessModel: "Subscription pricing is listed.",
  signals: [{ type: "pricing", fact: "A paid plan is listed.", sourceIds: ["source-1"] }],
  angle: "Ask how the founder thinks about planning as the product grows.",
  opener: ["I noticed your paid plan.", "It makes the product easy to try.", "How are you thinking about planning as adoption grows?"],
  citations: [
    { line: 1, sourceIds: ["source-1"] },
    { line: 2, sourceIds: ["source-1"] },
    { line: 3, sourceIds: ["source-1"] },
  ],
  confidence: "high",
} as const

describe("structured research output", () => {
  it("accepts exactly three opener strings", () => {
    expect(researchResultSchema.safeParse(base).success).toBe(true)
  })

  it("rejects extra keys and missing lines", () => {
    expect(researchResultSchema.safeParse({ ...base, opener: base.opener.slice(0, 2) }).success).toBe(false)
    expect(researchResultSchema.safeParse({ ...base, unsupported: true }).success).toBe(false)
  })
})
