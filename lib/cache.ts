type CacheEntry<T> = { value: T; expiresAt: number }

export class BoundedTtlCache<T> {
  private readonly store = new Map<string, CacheEntry<T>>()
  constructor(private readonly maxEntries: number, private readonly ttlMs: number) {}

  get(key: string) {
    const entry = this.store.get(key)
    if (!entry) return undefined
    if (entry.expiresAt < Date.now()) {
      this.store.delete(key)
      return undefined
    }
    this.store.delete(key)
    this.store.set(key, entry)
    return entry.value
  }

  set(key: string, value: T, ttlMs = this.ttlMs) {
    if (this.store.has(key)) this.store.delete(key)
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs })
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value
      if (oldest) this.store.delete(oldest)
      else break
    }
  }
}
