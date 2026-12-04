import { describe, expect, it } from "vitest"
import { stripCitationMarkers } from "../lib/citation-markers"

describe("recipient-facing citation cleanup", () => {
  it("removes generated source markers while keeping email formatting and placeholders", () => {
    const draft = "Hi,\n\nLinear supports BYOK. [source-e6805c1d62220ce9]\nHow did you decide? (source-00eec37a9c2d0f51)\n\nBest,\n[Your name]"
    expect(stripCitationMarkers(draft)).toBe("Hi,\n\nLinear supports BYOK.\nHow did you decide?\n\nBest,\n[Your name]")
  })

  it("handles grouped and bare IDs without stripping ordinary words or numbers", () => {
    expect(stripCitationMarkers("Open-source tools for 3 teams [source-first, source-second]. source-e6805c1d62220ce9")).toBe("Open-source tools for 3 teams.")
  })
})
