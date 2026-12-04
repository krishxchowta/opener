import { describe, expect, it } from "vitest"
import { resolveCatalogModel } from "../lib/models"

const luna = { id: "openai/gpt-6-luna", name: "GPT-6 Luna" }
const other = { id: "other/gpt-6-luna", name: "Other Luna" }
const haiku = { id: "anthropic/claude-haiku-5.5", name: "Claude Haiku" }

describe("gateway model pricing lookup", () => {
  it("resolves the unqualified ID returned by the gateway", () => {
    expect(resolveCatalogModel([luna, haiku], "gpt-6-luna", luna.id)).toBe(luna)
  })

  it("does not substitute a price for an ambiguous or unknown model", () => {
    expect(resolveCatalogModel([luna, other, haiku], "gpt-6-luna", haiku.id)).toBeUndefined()
    expect(resolveCatalogModel([luna, haiku], "unknown/gpt-6-luna", luna.id)).toBeUndefined()
    expect(resolveCatalogModel([luna, other], "gpt-6-luna", other.id)).toBe(other)
  })

  it("uses the responding model's catalog entry after a fallback", () => {
    expect(resolveCatalogModel([luna, haiku], "claude-haiku-5.5", luna.id)).toBe(haiku)
  })
})
