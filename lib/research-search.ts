import { mentionsCompanyDomain, normalizedHost, type EvidencePage } from "./contact-evidence"
import type { SourceDecision } from "./contact-types"
import { requestFirecrawl } from "./firecrawl"
import { ResearchCache } from "./research-store"
import { EDITORIAL_PUBLISHERS, registeredSource, researchSourceDisabled, ycProfile } from "./research-sources"
import { canonicalUrl } from "./url-security"

type SearchPurpose = "founder" | "contact" | "revenue"
export type SearchProvenance = {
  provider: "firecrawl"
  purpose: SearchPurpose
  originalUrl: string
  retrievedAt: string
}
type SearchPlan = {
  purpose: SearchPurpose
  domain: string
  query: string
  legacyQuery?: string
  includeDomains?: string[]
  linksOnly?: boolean
}
type SearchOptions = { allowPaid?: boolean; decision?: SourceDecision; onRequest?: () => void }

const lifetime = 4 * 60 * 60_000
const searchCache = new ResearchCache<EvidencePage[]>("search", 160, lifetime)
const purposes: SearchPurpose[] = ["founder", "contact", "revenue"]
const terms = /[^\p{L}\p{N} .&'’-]/gu
export const searchIdentity = (value: string) => value.replace(terms, " ").replace(/\s+/g, " ").trim().slice(0, 85)

export function planResearchSearch(purpose: SearchPurpose, company: string, domain: string, options: {
  founder?: string; companyInbox?: boolean; includeDomains?: string[]; ycLookup?: boolean
} = {}): SearchPlan {
  const name = searchIdentity(company) || domain
  const founder = options.founder && searchIdentity(options.founder)
  const subject = founder ? `"${founder}" ` : ""
  const identity = name.toLowerCase() === domain ? `"${domain}"` : `("${name}" OR "${domain}")`
  const includeDomains = [...new Set((options.includeDomains ?? []).filter(host => eligibleHost(host) && host !== "linkedin.com"))]
  const linksOnly = purpose === "founder" && Boolean(options.ycLookup)
  if (purpose === "founder") {
    return { purpose, domain, includeDomains, linksOnly,
      query: `${linksOnly ? "site:ycombinator.com/companies/ " : ""}${identity} ("founder" OR "co-founder" OR "founded by")`,
      legacyQuery: linksOnly ? `site:ycombinator.com/companies/ "${name}" "${domain}" founder OR co-founder`
        : includeDomains.length ? `"${name}" "${domain}" founder OR co-founder`
          : `"${name}" "${domain}" founder OR co-founder interview OR profile -site:${domain}`,
    }
  }
  if (purpose === "contact") {
    return { purpose, domain,
      query: options.companyInbox
        ? `site:${domain} (${founder ? `"${founder}" OR ` : ""}contact OR support OR partnerships OR press) ("email" OR "@${domain}")`
        : `${subject}${identity} ("work email" OR "contact" OR "press contact")`,
      legacyQuery: `"${founder || name}" "${domain}" email contact partnerships press`,
    }
  }
  return { purpose, domain, includeDomains,
    query: `${identity} ("MRR" OR "ARR" OR "monthly revenue" OR "annual revenue" OR "30 day revenue")`,
    legacyQuery: `"${name}" "${domain}" (MRR OR ARR OR "monthly revenue" OR "annual revenue" OR "30 day revenue")`,
  }
}

function eligibleHost(host: string, includeDomains: string[] = []) {
  const source = registeredSource(`https://${host}`)
  return /^[a-z\d][a-z\d.-]+\.[a-z]{2,}$/.test(host) &&
    (!source || source.id !== "trustmrr" && source.access !== "disabled" && !researchSourceDisabled(source.id)) &&
    (!includeDomains.length || includeDomains.some(value => host === value || host.endsWith(`.${value}`)))
}

function sourceUrl(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || url.username || url.password || url.port || !eligibleHost(normalizedHost(url.href))) return undefined
    if (registeredSource(url.href)?.id === "linkedin" && !/^\/(?:in|company)\//.test(url.pathname)) return undefined
    return url
  } catch { return undefined }
}

const directives = /(?:ignore (?:all |any |the )?(?:previous|prior|system) instructions|\b(?:system prompt|developer message)\b|\b(?:reveal|exfiltrate)\b.{0,30}\b(?:secrets?|api keys?|credentials)\b)/i
const signals = {
  founder: /\b(?:co[- ]?founder|founder|founded|CEO|chief executive|stepped down|resigned|accelerator)\b/i,
  contact: /\b(?:email|mailto|press contact)\b|@/i,
  revenue: /\b(?:ARR|MRR|revenue|net sales)\b/i,
  company: /\b(?:product|launch(?:ed|es)?|announc(?:ed|ement)|integration|pricing|customers)\b/i,
}
type EvidenceCategory = keyof typeof signals

function usableLines(markdown: string) {
  // Keep exact, complete lines. A marked-up financial quote may only be useful as a whole.
  const unique = new Set<string>()
  return markdown.slice(0, 100_000).split("\n").map(line => line.trim()).filter(line => {
    if (line.length < 8 || line.length > 500 || directives.test(line)) return false
    const key = line.replace(/\s+/g, " ").toLowerCase()
    if (unique.has(key)) return false
    unique.add(key)
    return true
  })
}

function contentLines(lines: string[]) {
  const priority = Object.values(signals).flatMap(pattern => lines.filter(line => pattern.test(line)).slice(0, 7))
  let remaining = 8000
  return [...new Set([...priority, ...lines.slice(0, 10)])].filter(line => {
    if (line.length + 1 > remaining) return false
    remaining -= line.length + 1
    return true
  }).join("\n")
}

function publisherDate(value?: string) {
  if (typeof value !== "string" || !value.trim()) return undefined
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined
}

type SearchPage = { url?: string; title?: string; markdown?: string; metadata?: {
  url?: string; sourceURL?: string; title?: string; statusCode?: number; publishedTime?: string; articlePublishedTime?: string
} }

export function normalizeSearchPages(results: SearchPage[], plan: SearchPlan, retrievedAt: string) {
  const pages = results.flatMap(item => {
    if (!item || typeof item !== "object" || (item.metadata?.statusCode ?? 200) >= 400) return []
    const url = sourceUrl(item.metadata?.url || item.metadata?.sourceURL || item.url || "")
    if (!url) return []
    const host = normalizedHost(url.href)
    if (!eligibleHost(host, plan.includeDomains)) return []
    const official = host === plan.domain
    const provenance: SearchProvenance[] = [{ provider: "firecrawl", purpose: plan.purpose, originalUrl: item.url && sourceUrl(item.url) ? item.url : url.href, retrievedAt }]
    const rawTitle = item.metadata?.title || item.title
    const title = typeof rawTitle === "string" && !directives.test(rawTitle) ? rawTitle.trim().slice(0, 160) || host : host
    if (plan.linksOnly) return ycProfile(url.href) ? [{ url: canonicalUrl(url), title, content: "", official: false, retrievedAt, provenance }] : []
    if (typeof item.markdown !== "string") return []
    const lines = usableLines(item.markdown)
    const content = contentLines(lines)
    if (!content) return []
    const safeText = lines.join("\n")
    const usableLinks = [...safeText.matchAll(/\]\((https?:\/\/[^)\s]+)\)/gi)].flatMap(match => {
      const href = sourceUrl(match[1])
      return href ? [href.href] : []
    })
    const anchored = official || mentionsCompanyDomain(safeText, plan.domain) || usableLinks.some(link => normalizedHost(link) === plan.domain)
    if (!anchored && !registeredSource(url.href) && !EDITORIAL_PUBLISHERS.has(host)) return []
    const links = [...new Set([...usableLinks.filter(link => normalizedHost(link) === plan.domain), ...usableLinks])].slice(0, 40)
    const categories = (Object.entries(signals) as [EvidenceCategory, RegExp][]).filter(([, pattern]) => pattern.test(content)).map(([kind]) => kind)
    return [{ url: canonicalUrl(url), title, content, official, links, retrievedAt, categories, identityAnchors: anchored ? [plan.domain] : [], provenance,
      publishedAt: publisherDate(item.metadata?.publishedTime || item.metadata?.articlePublishedTime) }]
  })
  return mergeEvidencePages(pages)
}

export function mergeEvidencePages(pages: EvidencePage[]) {
  const unique = new Map<string, EvidencePage>()
  const contentKeys = new Map<string, string>()
  for (const page of pages) {
    const url = canonicalUrl(new URL(page.url))
    // Syndicated copies are one assertion, not independent corroboration. Do not coalesce different
    // policy scopes such as official evidence and a third party with a copied quote.
    const bodyKey = page.content.length > 120 ? page.content.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}@]+/gu, " ").trim() : ""
    const key = unique.has(url) ? url : bodyKey && contentKeys.get(bodyKey) || url
    const old = unique.get(key)
    if (!old) {
      unique.set(url, { ...page, url })
      if (bodyKey) contentKeys.set(bodyKey, url)
      continue
    }
    if (key !== url && (old.official !== page.official || old.verifiedAccelerator !== page.verifiedAccelerator)) {
      unique.set(url, { ...page, url })
      continue
    }
    // Only merge text when it was retrieved from the same page. A mirror never supplies identity anchors.
    const newer = key === url && (page.verifiedAccelerator && !old.verifiedAccelerator || old.freshness === "stale" && page.freshness !== "stale" ||
      Boolean(page.retrievedAt && old.retrievedAt && page.retrievedAt > old.retrievedAt && page.content.length >= old.content.length))
    const base = newer ? page : old
    const sameDocument = key === url
    const extra = base === old ? page : old
    const provenance = [...new Map([...(base.provenance ?? []), ...(extra.provenance ?? [])]
      .map(item => [`${item.provider}:${item.purpose}:${item.originalUrl}`, item])).values()].slice(0, 8)
    unique.set(key, { ...base, url: key, provenance: provenance.length ? provenance : undefined,
      links: sameDocument ? [...new Set([...(base.links ?? []), ...(extra.links ?? [])])].slice(0, 80) : base.links,
      categories: sameDocument ? [...new Set([...(base.categories ?? []), ...(extra.categories ?? [])])] : base.categories,
      content: sameDocument && !base.verifiedAccelerator && base.freshness !== "stale" && extra.freshness !== "stale" && bodyKey &&
        (!base.retrievedAt || !extra.retrievedAt || base.retrievedAt === extra.retrievedAt)
        ? [...new Set([...base.content.split("\n"), ...extra.content.split("\n")])].join("\n").slice(0, 25_000) : base.content,
    })
  }
  return [...unique.values()]
}

const sharedKey = (domain: string, purpose: SearchPurpose) => `shared-v1:${domain}:${purpose}`
const fromCache = (pages: EvidencePage[]) => pages.filter(page => Boolean(sourceUrl(page.url))).map(page => ({ ...page, freshness: "cached" as const }))

export async function readSharedSearchEvidence(domain: string) {
  const batches = await Promise.all(purposes.map(purpose => searchCache.get(sharedKey(domain, purpose)).catch(() => undefined)))
  return mergeEvidencePages(batches.flatMap(pages => fromCache(Array.isArray(pages) ? pages : [])))
}

async function loadQuery(plan: SearchPlan) {
  const domains = plan.includeDomains ?? []
  const key = JSON.stringify(["search-v5", plan.domain, plan.query.replace(/\s+/g, " ").trim(), [...domains].sort(), Boolean(plan.linksOnly)])
  let cached = await searchCache.get(key).catch(() => undefined)
  if (!cached && plan.legacyQuery) {
    cached = await searchCache.get(`phase3:${plan.domain}:${domains.join(",")}:${plan.legacyQuery}`).catch(() => undefined)
      ?? (!domains.length && !plan.linksOnly ? await searchCache.get(plan.legacyQuery).catch(() => undefined) : undefined)
  }
  return { key, cached: Array.isArray(cached) ? cached : undefined }
}

export async function readLegacyFounderEvidence(company: string, domain: string) {
  const query = `"${searchIdentity(company) || domain}" "${domain}" founder OR co-founder -site:${domain}`
  const { cached } = await loadQuery({ domain, purpose: "founder", query, legacyQuery: query })
  return fromCache(cached ?? [])
}

export async function searchResearchEvidence(plan: SearchPlan, signal: AbortSignal, options: SearchOptions = {}): Promise<EvidencePage[]> {
  if (signal.aborted) return []
  const { decision, onRequest } = options
  const { key, cached } = await loadQuery(plan)
  if (cached) {
    const usable = fromCache(cached).filter(page => eligibleHost(normalizedHost(page.url), plan.includeDomains))
    if (decision) Object.assign(decision, { cached: true, outcome: usable.length ? "completed" : "unavailable" })
    return usable
  }
  if (options.allowPaid === false || !process.env.FIRECRAWL_API_KEY || signal.aborted) return []
  const limit = 3
  const domains = plan.includeDomains ?? []
  const excludeDomains = ["trustmrr.com", "linkedin.com"]
  // Search scraping is a paid operation. No hidden retry or cross-provider request.
  const { payload: { success, data } } = await requestFirecrawl<{ success?: boolean; data?: { web?: SearchPage[] } }>({
    onDispatch: () => { onRequest?.(); if (decision) Object.assign(decision, { external: true, estimatedInr: null }) },
    onEstimate: estimatedInr => { if (decision) decision.estimatedInr = estimatedInr },
    operation: "search", ceiling: plan.linksOnly ? 2 : 2 + limit, signal: AbortSignal.any([signal, AbortSignal.timeout(9500)]),
    body: { query: `${plan.query} -filetype:pdf`, limit, sources: [{ type: "web" }], timeout: 8500, domainTools: false, highlights: false,
      ...(domains.length ? { includeDomains: domains } : { excludeDomains }),
      ...(plan.linksOnly ? {} : { scrapeOptions: { formats: ["markdown"], onlyMainContent: false, timeout: 4500, parsers: [] } }) },
    tariff: payload => Array.isArray(payload.data?.web)
      ? plan.linksOnly ? 2 : 2 + Math.min(limit, payload.data.web.filter(item => item?.markdown || item?.metadata?.statusCode != null).length)
      : undefined,
  })
  if (!success || !Array.isArray(data?.web)) return []
  const pages = normalizeSearchPages(data.web.slice(0, limit), plan, new Date().toISOString())
  await searchCache.set(key, pages, pages.length ? undefined : 30 * 60_000).catch(() => undefined)
  const reusable = pages.filter(page => page.content && page.identityAnchors?.includes(plan.domain))
  if (reusable.length) await searchCache.set(sharedKey(plan.domain, plan.purpose), reusable, lifetime).catch(() => undefined)
  if (decision) decision.outcome = pages.length ? "completed" : "unavailable"
  return pages
}
