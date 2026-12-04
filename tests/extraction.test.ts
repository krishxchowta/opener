import { describe, expect, it } from "vitest"
import { cleanText, parseHtml, rankLinks } from "../lib/extraction"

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

it("retains an official author biography outside the main article text", () => {
  const url = new URL("https://www.bannerbear.com/blog/sample")
  const page = parseHtml(`<main><p>Notes on generating images from a template.</p></main>
    <div><em>About the author</em><strong><span>Jon Yongfook</span><a>@yongfook</a></strong>
    <p>Jon is the founder of Bannerbear. He writes about automation.</p></div>`, url)
  expect(page.content).toContain("About the author: Jon Yongfook | Jon is the founder of Bannerbear.")
})

it("preserves a visibly published company inbox from an official support page", () => {
  const email = "support@sample.example"
  const key = 83
  const encoded = Buffer.from([key, ...Buffer.from(email).map(byte => byte ^ key)]).toString("hex")
  const { content } = parseHtml(`<main><p>Email our support team.</p><span class="__cf_email__" data-cfemail="${encoded}">[email protected]</span></main>`, new URL("https://sample.example/support/"))
  expect(content).toContain(email)
})
