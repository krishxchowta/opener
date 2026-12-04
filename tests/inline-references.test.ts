import { expect, it } from "vitest"
import { inlineReferences } from "../lib/inline-references"

it("preserves prose, email addresses, code and ordinary dotted text", () => {
  const text = "Texas.hello v2.0 e.g. docs. Please buffer this. support@buffer.com. `https://buffer.com`"
  expect(inlineReferences(text, "Buffer", "buffer.com")).toEqual([{ kind: "text", text }])
})

it("marks a company and known domain without taking punctuation or matching a lookalike", () => {
  const text = "I noticed Buffer (buffer.com). Ignore buffer.com.example."
  expect(inlineReferences(text, "Buffer", "https://www.buffer.com/")).toEqual([
    { kind: "text", text: "I noticed " },
    { kind: "company", text: "Buffer" },
    { kind: "text", text: " (" },
    { kind: "link", text: "buffer.com", href: "https://buffer.com/" },
    { kind: "text", text: "). Ignore buffer.com.example." },
  ])
  expect(inlineReferences("See buffer.com.", "Buffer", "buffer.com").at(-1)).toEqual({ kind: "text", text: "." })
})

it("renders documentation links using their label and keeps the complete destination", () => {
  const parts = inlineReferences("See [API docs](https://docs.example.com/api_(v2)), then https://example.com/path.", "", "")
  expect(parts).toEqual([
    { kind: "text", text: "See " },
    { kind: "link", text: "API docs", href: "https://docs.example.com/api_(v2)" },
    { kind: "text", text: ", then " },
    { kind: "link", text: "https://example.com/path", href: "https://example.com/path" },
    { kind: "text", text: "." },
  ])
})
