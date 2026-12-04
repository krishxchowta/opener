import { describe, expect, it, vi } from "vitest"
import { BoundedTtlCache } from "../lib/cache"

describe("bounded TTL cache", () => {
  it("evicts the least recently used entry", () => {
    const cache = new BoundedTtlCache<number>(2, 1000)
    cache.set("a", 1)
    cache.set("b", 2)
    expect(cache.get("a")).toBe(1)
    cache.set("c", 3)
    expect(cache.get("b")).toBeUndefined()
    expect(cache.get("a")).toBe(1)
  })

  it("expires entries", () => {
    vi.useFakeTimers()
    const cache = new BoundedTtlCache<number>(2, 100)
    cache.set("a", 1)
    vi.advanceTimersByTime(101)
    expect(cache.get("a")).toBeUndefined()
    vi.useRealTimers()
  })
})
