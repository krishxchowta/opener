import { describe, expect, it } from "vitest"
import { selectExcerpt } from "../lib/excerpts"

describe("citation excerpts", () => {
  const intro = "The product helps software teams coordinate planning and delivery."
  const billing = "Your provider bills model usage directly, while sandbox runtime uses Linear AI credits."
  const content = `[Skip to content →](https://linear.app/changelog/update#skip-nav)\n${intro}\n${billing}`

  it("excludes Markdown navigation from the preview", () => {
    expect(selectExcerpt(content)).toBe(intro)
  })

  it("uses the original source passage most relevant to the cited line", () => {
    expect(selectExcerpt(content, "Linear separates model usage billed by providers from sandbox runtime.")).toBe(billing)
  })
})
