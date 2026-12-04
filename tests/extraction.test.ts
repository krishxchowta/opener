import { describe, expect, it } from "vitest"
import { cleanText, rankLinks } from "../lib/extraction"

describe("bounded page discovery", () => {
  it("prioritises high-signal same-domain pages", () => {
    const home = new URL("https://example.com/")
    const ranked = rankLinks(home, [
      "https://example.com/blog/post-1",
      "https://example.com/pricing",
      "https://example.com/about",
      "https://example.com/product/integrations",
      "https://other.example/pricing",
    ])
    expect(ranked.map(url => url.pathname).slice(0, 3)).toEqual(["/product/integrations", "/pricing", "/about"])
    expect(ranked.every(url => url.origin === home.origin)).toBe(true)
  })

  it("cleans whitespace without rewriting evidence", () => {
    expect(cleanText("Price\u00a0is   ₹999\n\n\nper month")).toBe("Price is ₹999\n\nper month")
  })
})
