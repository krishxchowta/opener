import { companyKey, normalizedHost } from "./contact-evidence"
import { hunterConfigured, reservePublicHunterCredits } from "./hunter"
import { isPublicDemo } from "./public-demo"
import { ResearchCache } from "./research-store"
import { creditRate, reserveUsage } from "./usage"

export class HunterPrivacyRestriction extends Error {}

type PublishedHit = { email: string; links: string[] }
const cache = new ResearchCache<{ hit: PublishedHit | null }>("contact", 120, 24 * 60 * 60_000)

function publishedHit(data: unknown, name: string, domain: string): PublishedHit | null {
  if (!data || typeof data !== "object") return null
  const { email, first_name, last_name, sources, provenance } = data as Record<string, unknown>
  if (provenance !== "found" || typeof email !== "string" || !/^[^@\s]+@[^@\s]+$/.test(email) ||
      typeof first_name !== "string" || typeof last_name !== "string" ||
      companyKey(`${first_name} ${last_name}`) !== companyKey(name) || email.split("@")[1].toLowerCase() !== domain ||
      !Array.isArray(sources)) return null
  const links = sources.flatMap(source => {
    if (!source || typeof source.uri !== "string" || source.still_on_page !== true) return []
    try {
      const url = new URL(source.uri)
      return url.protocol === "https:" && !url.username && !url.password && !url.port &&
        normalizedHost(url.href) === domain ? [url.href] : []
    } catch { return [] }
  })
  return links.length ? { email: email.toLowerCase(), links: [...new Set(links)].slice(0, 2) } : null
}

export async function findPublishedFounderEmail(name: string, domain: string, signal: AbortSignal, onRequest?: () => void) {
  const key = process.env.HUNTER_API_KEY
  if (!key || !hunterConfigured() || signal.aborted) return null
  const cacheKey = `hunter-found-v1:${domain}:${companyKey(name)}`
  const saved = await cache.get(cacheKey).catch(() => undefined)
  if (saved) return saved.hit
  const endpoint = new URL("https://api.hunter.io/v2/email-finder/found")
  endpoint.search = new URLSearchParams({ full_name: name, domain, max_duration: "5", verification_status: "valid,accept_all,unknown" }).toString()
  const rate = creditRate("hunter")
  const settle = await reserveUsage({ provider: "hunter", operation: "email_finder_found", ceiling: rate })
  let release: (() => Promise<void>) | undefined
  try {
    signal.throwIfAborted()
    if (isPublicDemo()) release = await reservePublicHunterCredits(1)
  } catch (error) {
    await settle({ status: "failed", credits: 0, estimate: 0, billingBasis: "rejected" })
    throw error
  }
  let response: Response
  let payload
  try {
    onRequest?.()
    response = await fetch(endpoint, { headers: { "X-API-KEY": key }, cache: "no-store", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) })
    payload = await response.json().catch(() => null)
  } catch (error) {
    await settle({ status: "uncertain", billingBasis: "unresolved" })
    throw error
  }
  const header = response.headers.get("x-credits-used")
  const unit = response.headers.get("x-credits-unit")
  const reported = header?.trim() && (unit === "credit" || unit === "search") && [0, 1].includes(Number(header)) ? Number(header) : undefined
  const clean = response.ok && (payload?.data === null || payload?.data && Object.hasOwn(payload.data, "email"))
  const rejected = [400, 401, 403, 404, 422, 429, 451].includes(response.status)
  const credits = reported ?? (rejected ? 0 : clean ? Number(Boolean(payload.data?.email)) : undefined)
  if (credits === 0) await release?.().catch(() => undefined)
  await settle({ httpStatus: response.status, providerId: response.headers.get("x-request-id") ?? undefined,
    status: credits === undefined ? "uncertain" : clean ? "completed" : "failed", credits,
    estimate: credits === undefined ? undefined : credits * rate,
    billingBasis: reported !== undefined ? "reported_credits" : rejected ? "rejected" : credits === undefined ? "unresolved" : "tariff_estimate" })
  if (response.status === 451) throw new HunterPrivacyRestriction("Public contact lookup is restricted for this person.")
  if (!clean) throw new Error("Hunter’s published-email lookup is unavailable.")
  const hit = publishedHit(payload.data, name, domain)
  await cache.set(cacheKey, { hit }, hit ? undefined : 2 * 60 * 60_000).catch(() => undefined)
  return hit
}
