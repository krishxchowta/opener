import type { EvidencePage } from "./contact-evidence"
import { normalizedHost } from "./contact-evidence"
import { mergeEvidencePages, planResearchSearch, readSharedSearchEvidence, searchResearchEvidence } from "./research-search"
import { isRevenuePdf, readRevenuePage } from "./extraction"
import { collectRevenue, rankRevenue, type RevenueResult } from "./revenue-evidence"
import { readCompanyRevenue, ResearchCache } from "./research-store"
import { registeredSource, researchSourceDisabled, routeFounderSources } from "./research-sources"
import { readSuppliedTrustMrrEvidence, trustMrrProfile } from "./trustmrr"
import type { SourcePage } from "./types"
import { BudgetError } from "./usage"
import { canonicalUrl } from "./url-security"

export type { RevenueEvidence, RevenueResult } from "./revenue-evidence"
const HOUR = 3_600_000
const revenueCache = new ResearchCache<RevenueResult>("revenue", 120, HOUR * 24)

export function qualifyRevenue(pages: EvidencePage[], company: string, domain: string, now = Date.now(), usdPerUnit: Record<string, number> = {}) {
  return rankRevenue(collectRevenue(pages, company, domain, now, usdPerUnit), now, usdPerUnit)
}

function revenueFx(now: number): Record<string, number> {
  try {
    const snapshot = JSON.parse(process.env.OPENER_REVENUE_USD_RATES || "null")
    const age = now - Date.parse(snapshot?.asOf)
    if (age >= 0 && age < 31 * 24 * HOUR && snapshot?.usdPerUnit && typeof snapshot.usdPerUnit === "object") return snapshot.usdPerUnit
  } catch { /* Other currencies remain unconverted without a recent configured snapshot. */ }
  return {}
}

function relevantUrls(values: string[], domain: string) {
  return [...new Set(values.flatMap(value => {
    try {
      const url = new URL(value)
      if (url.username || url.password || url.port || !["http:", "https:"].includes(url.protocol) || normalizedHost(value) !== domain) return []
      if (/^\/(?:metrics|open|transparency|revenue)\/?$/i.test(url.pathname) || isRevenuePdf(url)) return [canonicalUrl(url)]
    } catch { /* Ignore malformed page links. */ }
    return []
  }))].sort()
}

function researchTtl(result: RevenueResult) {
  if (result.qualification === "insufficient") return result.uncertainty === "conflicting-observations" ? 6 * HOUR : 45 * 60_000
  if (result.evidence?.classification === "payment-provider-backed" || result.evidence?.measurement === "trailing-30-day" || result.evidence?.observedAt) return 6 * HOUR
  if (result.evidence?.measurement === "annual-total") return 14 * 24 * HOUR
  return 48 * HOUR
}

function sourceDomains(domain: string, pages: EvidencePage[]) {
  const traits = routeFounderSources(pages.filter(page => page.official), domain).traits
  const reused = pages.flatMap(page => {
    const source = registeredSource(page.url)
    return source?.domain && source.paidSearch && source.evidence.includes("revenue") && source.id !== "trustmrr" &&
      !researchSourceDisabled(source.id) ? [source.domain] : []
  })
  const sites = traits.includes("bootstrap") ? ["indiehackers.com", "starterstory.com", "getlatka.com"] :
    traits.includes("india") ? ["yourstory.com", "inc42.com", "entrackr.com"] : ["techcrunch.com", "starterstory.com", "getlatka.com"]
  return [...new Set([domain, ...reused, ...sites])].filter(host => {
    const source = registeredSource(`https://${host}`)
    return !source || !researchSourceDisabled(source.id)
  }).slice(0, 4)
}

export async function researchRevenue(sources: SourcePage[], links: string[], company: string, domain: string, signal: AbortSignal,
  onResearch?: () => void, shared: EvidencePage[] | Promise<EvidencePage[]> = [], origin = `https://${domain}`, companyUrl = origin): Promise<RevenueResult> {
  const now = Date.now()
  const fx = revenueFx(now)
  let pages: EvidencePage[] = sources.map(source => ({ ...source, official: normalizedHost(source.url) === domain }))
  if (Array.isArray(shared)) pages.push(...shared)
  const initialLinks = [...links, ...pages.flatMap(page => page.official ? page.links ?? [] : [])]
  const initialTargets = relevantUrls(initialLinks, domain)
  const target = new URL(companyUrl)
  const key = JSON.stringify(["revenue-v4", origin, target.pathname, initialTargets, process.env.OPENER_REVENUE_USD_RATES])
  const [stored, cached, manual] = await Promise.all([
    readCompanyRevenue(origin).catch(() => undefined),
    revenueCache.getEntry(key).catch(() => undefined),
    readSuppliedTrustMrrEvidence(companyUrl, now, fx),
  ])
  const observationList = (result?: RevenueResult) => (result?.observations ?? (result?.evidence ? [result.evidence] : []))
    .filter(item => !trustMrrProfile(item.url))
  const retained = [...observationList(stored), ...observationList(cached?.value)].flatMap(item => {
    if (item.measurement) return [item]
    // Legacy official quotes can be reclassified. Do not carry forward their old qualification blindly.
    if (item.basis !== "company disclosure" || normalizedHost(item.url) !== domain) return []
    return collectRevenue([{
      url: item.url, title: item.title, content: item.quote, official: true,
      publishedAt: item.reportedAt ?? item.publishedAt,
      retrievedAt: item.retrievedAt ?? item.observedAt ?? stored?.retrievedAt,
      freshness: "cached",
    }], company, domain, now, fx)
  })
  const newObservations = () => [...manual, ...collectRevenue(pages, company, domain, now, fx)]
  // Keep stale observations for history, but never let an expired daily dashboard snapshot stand in for a refresh.
  const reusable = retained.filter(item => item.retrievedAt && now >= Date.parse(item.retrievedAt) &&
    now - Date.parse(item.retrievedAt) < researchTtl({ qualification: "within", evidence: item }))
  const earlier = retained.filter(item => !reusable.includes(item)).map(item => ({ ...item, sourceState: "earlier" as const }))
  const references = () => [...new Set([...initialLinks, ...pages.flatMap(page => page.official ? page.links ?? [] : []), ...manual.map(item => item.url)]
    .flatMap(link => trustMrrProfile(link) ?? []))].slice(0, 3).map(url => ({ title: "TrustMRR profile", url }))
  const stamp = new Date(now).toISOString()
  const finish = async (result: RevenueResult, freshness: RevenueResult["freshness"] = "fresh", issue?: RevenueResult["researchIssue"]) => {
    const refs = references()
    const earlierProof = result.evidence?.eligibility === "refresh-required"
    if (earlierProof && result.qualification === "insufficient") freshness = "stale"
    const output: RevenueResult = { ...result, observations: result.observations ?? [], references: refs.length ? refs : undefined, freshness,
      retrievedAt: result.evidence?.retrievedAt ?? (freshness === "cached" ? cached?.storedAt ?? stored?.retrievedAt : stamp), researchIssue: issue }
    if (freshness === "fresh" && !issue && !signal.aborted) await revenueCache.set(key, output, researchTtl(output)).catch(() => undefined)
    return output
  }
  const freshResult = () => rankRevenue([...earlier, ...reusable, ...newObservations()], now, fx)
  const usable = (result: RevenueResult) => result.qualification !== "insufficient" || result.uncertainty === "conflicting-observations"
  const cacheStatus = (result: RevenueResult): RevenueResult["freshness"] => result.evidence && (
    reusable.some(item => item.url === result.evidence?.url && item.retrievedAt === result.evidence?.retrievedAt) ||
    pages.some(page => page.url === result.evidence?.url && page.freshness === "cached")) ? "cached" : "fresh"

  let result = freshResult()
  if (usable(result)) return finish(result, cacheStatus(result))
  if (!Array.isArray(shared)) {
    const existing = await shared
    pages = mergeEvidencePages([...pages, ...existing])
    result = freshResult()
    if (usable(result)) return finish(result, cacheStatus(result))
  }
  if (Array.isArray(shared)) {
    pages = mergeEvidencePages([...pages, ...await readSharedSearchEvidence(domain)])
    result = freshResult()
    if (usable(result)) return finish(result, cacheStatus(result))
  }
  const candidates = relevantUrls([...links, ...pages.flatMap(page => page.official ? page.links ?? [] : [])], domain)
  const read = new Set(pages.map(page => page.url))
  const dashboard = candidates.find(link => !isRevenuePdf(new URL(link)) && !read.has(link))
  const report = candidates.filter(link => isRevenuePdf(new URL(link)) && !read.has(link)).filter(link => {
    const year = new URL(link).pathname.match(/(?:19|20)\d{2}/)?.[0]
    return !year || Number(year) >= new Date(now).getUTCFullYear() - 1
  }).sort().at(-1)
  // A negative result suppresses repeat requests only for the same set of available links.
  if (cached?.value.qualification === "insufficient" && candidates.every(link => initialTargets.includes(link))) {
    return finish(result, "cached")
  }

  let problem: RevenueResult["researchIssue"]
  const failed = (error: unknown) => {
    if (error instanceof BudgetError) problem = "budget"
    else if (!problem) problem = "unavailable"
  }
  const readPage = async (link: string) => {
    try {
      const source = await readRevenuePage(link, signal, onResearch)
      pages.push({ ...source, official: normalizedHost(source.url) === domain })
    } catch (error) { failed(error) }
  }
  if (dashboard && !signal.aborted) {
    await readPage(dashboard)
    result = freshResult()
    if (usable(result)) return finish(result, cacheStatus(result))
  }
  if (!signal.aborted && process.env.FIRECRAWL_API_KEY) {
    const plan = planResearchSearch("revenue", company, domain, { includeDomains: sourceDomains(domain, pages) })
    try {
      const found = await searchResearchEvidence(plan, signal, { onRequest: onResearch })
      pages = mergeEvidencePages([...pages, ...found])
      result = freshResult()
      if (usable(result)) return finish(result, cacheStatus(result))
    } catch (error) { failed(error) }
  }
  if (report && !signal.aborted && problem !== "budget" && process.env.FIRECRAWL_API_KEY) {
    await readPage(report)
    result = freshResult()
    if (usable(result)) return finish(result, cacheStatus(result))
  }
  const older = result.evidence?.eligibility === "refresh-required" || result.evidence?.eligibility === "historical"
  return finish(result, problem && older ? "stale" : "fresh", problem)
}
