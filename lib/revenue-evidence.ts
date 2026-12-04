import type { EvidencePage } from "./contact-evidence"
import { companyKey, mentionsCompanyDomain, normalizedHost } from "./contact-evidence"
import type { ContactSource } from "./contact-types"
import { EDITORIAL_PUBLISHERS, registeredSource } from "./research-sources"
import type { EvidenceConflict, EvidenceStamp } from "./types"

export type RevenueMetric = "mrr" | "arr" | "trailing-30-day" | "calendar-month" | "monthly-total" |
  "annual-total" | "lifetime" | "one-time" | "gmv" | "profit" | "funding" | "valuation"
export type RevenueClassification = "payment-provider-backed" | "officially disclosed" | "founder-reported" |
  "third-party reported" | "estimated"
type Qualification = "within" | "below" | "above" | "insufficient"
type Eligibility = "current" | "historical" | "unverified-period" | "unverified-company" | "unsupported-metric" | "estimated" | "missing-fx" | "refresh-required"

export type RevenueEvidence = ContactSource & {
  amount: number
  currency: string
  // Old records retain these fields. New consumers should prefer measurement and classification.
  period: "monthly" | "annual" | "other"
  metric: "recurring" | "total"
  basis: "company disclosure" | "reported disclosure" | "third-party estimate"
  measurement?: RevenueMetric
  classification?: RevenueClassification
  reportedAt?: string
  observedAt?: string
  periodStart?: string
  periodEnd?: string
  updatedAt?: string
  method?: string
  identity?: { domain: string; name: string; match: "verified" | "ambiguous"; scope: "product" | "company" | "portfolio"; website?: string }
  monthlyUsd: number | null
  rangeHigh?: number
  monthlyUsdHigh?: number | null
  sourceState?: "earlier"
  evidenceFreshness?: "current" | "historical" | "undated"
  eligibility?: Eligibility
}

export type RevenueResult = EvidenceStamp & {
  qualification: Qualification
  evidence: RevenueEvidence | null
  observations?: RevenueEvidence[]
  historicalQualification?: Exclude<Qualification, "insufficient">
  uncertainty?: "estimate-overlaps" | "conflicting-observations"
  references?: { title: string; url: string }[]
  researchIssue?: "budget" | "unavailable"
}

const DAY = 86_400_000
const classifications: Record<RevenueClassification, number> = {
  "payment-provider-backed": 5, "officially disclosed": 4, "founder-reported": 3, "third-party reported": 2, estimated: 1,
}
const measures: [RevenueMetric, RegExp][] = [
  ["gmv", /\b(?:GMV|gross merchandise value|transaction volume|processing volume)\b/i],
  ["profit", /\b(?:net profit|profit|EBITDA)\b/i],
  ["funding", /\b(?:funding|fundraise|raised|funding round)\b/i],
  ["valuation", /\bvaluation\b/i],
  ["one-time", /\b(?:one[- ]time sales|one[- ]off revenue)\b/i],
  ["lifetime", /\b(?:lifetime (?:sales|revenue)|all[- ]time revenue|total available revenue)\b/i],
  ["mrr", /\b(?:MRR|monthly recurring revenue)\b/i],
  ["arr", /\b(?:ARR|annual recurring revenue)\b/i],
  ["trailing-30-day", /\b(?:(?:last|trailing|past|rolling) 30 days(?:'|’)? (?:of )?revenue|30[- ]day revenue|(?:sales|revenue) (?:in |over |for )?(?:the )?(?:last|trailing|past) 30 days)\b/i],
  ["calendar-month", /\b(?:calendar[- ]month revenue|(?:revenue|sales) (?:for|in) (?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?))\b/i],
  ["monthly-total", /\b(?:monthly revenue|revenue per month|revenue a month|revenue.{1,35}(?:per month|a month|this month|last month))\b/i],
  ["annual-total", /\b(?:annual (?:sales|revenue)|yearly revenue|revenue per year|(?:FY|fiscal year).{0,28}revenue|revenue.{1,35}(?:annually|per year|a year))\b/i],
]

const missingActual = /\b(?:forecast(?:s|ing|ed)?|project(?:ed|s|ing|ion|ions)?|goal|target|hopes?|on track|up to|pipeline|pricing tier|plans? start)\b/i
const estimate = /\b(?:estimated?|estimates|approximation|approximated)\b/i
const aggregate = /\b(?:across (?:all|its|our|their|his|her) (?:products|companies|apps)|portfolio revenue|combined revenue|consolidated revenue|group revenue)\b/i
const providerCurrency = /\b(?:USD|EUR|GBP|INR|CAD|AUD|NZD|SGD|JPY|CHF|SEK|NOK|BRL)\b/
const money = /(?:(\b(?:USD|EUR|GBP|INR|CAD|AUD|NZD|SGD|JPY|CHF|SEK|NOK|BRL)\s*)?((?:US|CA|AU|NZ|SG|C|A|S)\$|[$€£₹¥])|(\b(?:USD|EUR|GBP|INR|CAD|AUD|NZD|SGD|JPY|CHF|SEK|NOK|BRL))\s+)\s*(\d[\d,]*(?:\.\d+)?)\s*(million|thousand|[kmb]\b)?/gi
const symbols: Record<string, string> = { "$": "USD", "US$": "USD", "€": "EUR", "£": "GBP", "₹": "INR", "¥": "JPY", "C$": "CAD", "CA$": "CAD",
  "A$": "AUD", "AU$": "AUD", "NZ$": "NZD", "S$": "SGD", "SG$": "SGD" }
const monthlyMeasures = new Set<RevenueMetric>(["mrr", "arr", "trailing-30-day", "calendar-month", "monthly-total", "annual-total"])
const annualMeasures = new Set<RevenueMetric>(["arr", "annual-total"])

export function revenueDate(value?: string) {
  if (!value) return undefined
  if (/^(?:19|20)\d{2}$/.test(value)) return value
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : undefined
}

export function revenueAgeLimit(measurement: RevenueMetric) {
  if (measurement === "annual-total") return 450 * DAY
  if (measurement === "trailing-30-day") return 14 * DAY
  return 120 * DAY
}

function asOf(item: RevenueEvidence) {
  return item.periodEnd ?? item.reportedAt ?? item.observedAt
}

function datedEligibility(item: RevenueEvidence, now: number): Eligibility {
  if (item.identity?.match !== "verified" || item.identity.scope === "portfolio") return "unverified-company"
  if (!item.measurement || !monthlyMeasures.has(item.measurement)) return "unsupported-metric"
  if (item.classification === "estimated" || item.rangeHigh !== undefined) return "estimated"
  if (item.monthlyUsd === null) return "missing-fx"
  const date = asOf(item)
  const timestamp = date ? Date.parse(date) : NaN
  if (!Number.isFinite(timestamp) || now < timestamp) return "unverified-period"
  // A year alone is not a current reporting date, even if it is this calendar year.
  if (date?.length === 4) return Number(date) < new Date(now).getUTCFullYear() ? "historical" : "unverified-period"
  if (now - timestamp > revenueAgeLimit(item.measurement)) return "historical"
  return item.sourceState === "earlier" ? "refresh-required" : "current"
}

export function normalizeRevenue(item: RevenueEvidence, now: number, fx: Record<string, number>): RevenueEvidence {
  const rate = item.currency === "USD" ? 1 : fx[item.currency]
  const divider = item.measurement && annualMeasures.has(item.measurement) ? 12 : 1
  const applicable = item.measurement && monthlyMeasures.has(item.measurement) && Number.isFinite(rate) && rate > 0
  const monthlyUsd = applicable ? item.amount * rate / divider : null
  const monthlyUsdHigh = applicable && item.rangeHigh !== undefined ? item.rangeHigh * rate / divider : undefined
  const normalized = { ...item, monthlyUsd: Number.isFinite(monthlyUsd) ? monthlyUsd : null,
    monthlyUsdHigh: Number.isFinite(monthlyUsdHigh) ? monthlyUsdHigh : undefined }
  const eligibility = datedEligibility(normalized, now)
  const stamp = asOf(item)
  const time = stamp ? Date.parse(stamp) : NaN
  const evidenceFreshness = !Number.isFinite(time) || time > now ? "undated" :
    stamp?.length === 4 || now - time > revenueAgeLimit(item.measurement ?? "monthly-total") ? "historical" : "current"
  return { ...normalized, eligibility, evidenceFreshness }
}

type MoneyMention = { start: number; end: number; digits: string; suffix?: string; symbol?: string; currency?: string }

function moneyMentions(quote: string): MoneyMention[] {
  const mentions = [...quote.matchAll(money)].map(match => {
    const [text, prefix, symbol, code, digits, suffix] = match
    return { start: match.index, end: match.index + text.trimEnd().length, digits, suffix, symbol, currency: prefix?.trim() ?? code }
  })
  if (mentions.length !== 1) return mentions
  const first = mentions[0]
  const bare = /^\s*(?:to\s+|[-–—]\s*)(\d[\d,]*(?:\.\d+)?)\s*(million|thousand|[kmb]\b)?/i.exec(quote.slice(first.end))
  if (!bare) return mentions
  if (!first.suffix && bare[2] && Number(first.digits.replace(/,/g, "")) < 1000) first.suffix = bare[2]
  return [first, { ...first, start: first.end + bare[0].indexOf(bare[1]), end: first.end + bare[0].length,
    digits: bare[1], suffix: bare[2] ?? first.suffix }]
}

function amountOf(mention: MoneyMention, quote: string) {
  const { digits, suffix, symbol } = mention
  const value = Number(digits.replace(/,/g, "")) * ({ k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9 }[suffix?.toLowerCase() ?? ""] ?? 1)
  const currency = mention.currency?.toUpperCase() || (symbol === "$" ? quote.match(providerCurrency)?.[0] ?? "USD" : symbols[symbol?.toUpperCase() ?? ""])
  if (!currency || !Number.isFinite(value) || value < 0) return undefined
  return { value, currency }
}

function companyInQuote(quote: string, company: string) {
  const name = companyKey(company)
  return Boolean(name && ` ${companyKey(quote)} `.includes(` ${name} `))
}

function monthRange(quote: string) {
  const named = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+((?:19|20)\d{2})\b/i.exec(quote)
  if (!named) return {}
  const start = new Date(Date.parse(`${named[1]} 1, ${named[2]} UTC`))
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0))
  return { periodStart: start.toISOString().slice(0, 10), periodEnd: end.toISOString().slice(0, 10) }
}

function quoteDates(quote: string, measurement: RevenueMetric): { periodStart?: string; periodEnd?: string; reportedAt?: string; ambiguous?: boolean } {
  const dates = [...new Set(quote.match(/\b(?:19|20)\d{2}-\d{2}-\d{2}\b/g) ?? [])].filter(value => revenueDate(value) === value)
  if (dates.length > 1) return /\b(?:from|between|period)\b/i.test(quote) && dates.length === 2 && dates[0] < dates[1]
    ? { periodStart: dates[0], periodEnd: dates[1] } : { ambiguous: true }
  if (measurement === "calendar-month") {
    const month = monthRange(quote)
    if (month.periodEnd) return month
  }
  if (dates[0]) return { reportedAt: dates[0], ...(measurement === "trailing-30-day" && /\b(?:through|ending|ended)\b/i.test(quote) ? { periodEnd: dates[0] } : {}) }
  const years = [...new Set(quote.match(/(?<![\d,$])\b(?:19|20)\d{2}\b/g) ?? [])]
  return years.length > 1 ? { ambiguous: true } : { reportedAt: years[0] }
}

export function collectRevenue(pages: EvidencePage[], company: string, domain: string, now: number, fx: Record<string, number>): RevenueEvidence[] {
  return pages.flatMap(page => {
    const host = normalizedHost(page.url)
    if (!host || host === "trustmrr.com" || host.endsWith(".trustmrr.com")) return []
    const primary = page.official && host === domain
    const source = registeredSource(page.url)
    const editorial = EDITORIAL_PUBLISHERS.has(host) || source?.reliability === "editorial"
    const anchored = primary || page.identityAnchors?.includes(domain) || page.verifiedAccelerator === "yc" || mentionsCompanyDomain(page.content, domain) ||
      page.links?.some(link => normalizedHost(link) === domain)
    const publishedAt = revenueDate(page.publishedAt)
    const lines = [...new Set(page.content.split("\n").map(line => line.replace(/\s+/g, " ").trim()))]
    return lines.flatMap(quote => {
      if (!quote || quote.length > 425 || missingActual.test(quote)) return []
      const named = companyInQuote(quote, company)
      if (!primary && !named) return []
      const escapedName = company.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      const extendedName = escapedName && new RegExp(`\\b${escapedName} +[\\p{Lu}][\\p{L}]+ +(?:reported|earned|disclosed|reached|generated|posted|is|made|had)\\b`, "u")
      if (!primary && extendedName && extendedName.test(quote)) return []
      const labels = measures.flatMap(([measurement, pattern]) => {
        const match = pattern.exec(quote)
        return match ? [{ measurement, position: match.index, length: match[0].length }] : []
      })
      const expressions = moneyMentions(quote)
      if (!labels.length || !expressions.length || expressions.length > 2) return []
      const nearest = labels.sort((a, b) => Math.abs(a.position - expressions[0].start) - Math.abs(b.position - expressions[0].start))
      const distinctLabels = nearest.filter(label => !nearest.some(other => other !== label && other.position <= label.position &&
        other.position + other.length >= label.position + label.length && other.length > label.length))
      if (distinctLabels.length !== 1) return []
      const { measurement, position } = distinctLabels[0]
      if (["gmv", "profit", "funding", "valuation"].includes(measurement)) return []
      if (Math.abs(position - expressions[0].start) > 80 || quote[expressions[0].start - 1] === "-") return []
      const amount = amountOf(expressions[0], quote)
      const high = expressions[1] && /^(?:to|[-–—])$/i.test(quote.slice(expressions[0].end, expressions[1].start).trim())
        ? amountOf(expressions[1], quote) : undefined
      if (!amount || expressions.length === 2 && (!high || high.currency !== amount.currency || high.value < amount.value)) return []
      const dates = quoteDates(quote, measurement)
      const attributed = /\b(?:co[- ]?founder|founders?)\b.{0,110}\b(?:said|reported|disclosed|shared|told|wrote)\b/i.test(quote)
      const verified = Boolean(anchored && (primary || page.verifiedAccelerator || editorial || attributed && source?.evidence.includes("revenue")))
      if (!primary && !verified && !estimate.test(quote)) return []
      const classification: RevenueClassification = estimate.test(quote) || high ? "estimated" :
        primary ? "officially disclosed" : attributed ? "founder-reported" : "third-party reported"
      const dashboard = primary && /^\/(?:metrics|open|transparency|revenue)(?:\/|$)/i.test(new URL(page.url).pathname) &&
        /\b(?:dashboard|revenue metrics|monthly metrics|real[ -]time)\b/i.test(`${page.title} ${page.content.slice(0, 1200)}`) &&
        !/\b(?:historical|formerly|previously|as of|last (?:year|quarter))\b/i.test(quote)
      const historyMentioned = /\b(?:formerly|previously|historical|last year|years ago|at its peak|used to|in \d{4})\b/i.test(quote)
      const reportedAt = dates.ambiguous ? undefined : dates.reportedAt ??
        (!dates.periodEnd && !historyMentioned && !dashboard && measurement !== "trailing-30-day" && measurement !== "calendar-month" ? publishedAt : undefined)
      const retrievedAt = page.retrievedAt ?? (page.freshness === "stale" || page.freshness === "cached" ? undefined : new Date(now).toISOString())
      const observedAt = dashboard && !dates.ambiguous && !dates.periodEnd && !reportedAt && retrievedAt
        ? revenueDate(retrievedAt) : undefined
      return [normalizeRevenue({
        url: page.url, title: page.title, quote, amount: amount.value, currency: amount.currency, rangeHigh: high?.value,
        period: annualMeasures.has(measurement) ? "annual" : monthlyMeasures.has(measurement) ? "monthly" : "other",
        metric: measurement === "mrr" || measurement === "arr" ? "recurring" : "total",
        basis: classification === "estimated" ? "third-party estimate" : primary ? "company disclosure" : "reported disclosure",
        measurement, classification, publishedAt, reportedAt, observedAt, retrievedAt,
        sourceState: page.freshness === "stale" ? "earlier" : undefined,
        periodStart: dates.periodStart, periodEnd: dates.periodEnd,
        method: attributed ? "Attributed founder disclosure" : primary ? "Published on the company website" : "Reported by the cited source",
        identity: { domain, name: company, match: verified ? "verified" : "ambiguous", scope: aggregate.test(quote) ? "portfolio" : "company" },
        monthlyUsd: null,
      }, now, fx)]
    })
  })
}

export function revenueObservationKey(item: RevenueEvidence) {
  return JSON.stringify([item.url, item.measurement ?? item.metric, item.period, item.currency, item.amount,
    item.rangeHigh, asOf(item) ?? item.quote, item.identity?.domain, item.identity?.scope, item.identity?.match])
}

function compareEvidence(a: RevenueEvidence, b: RevenueEvidence) {
  const aQuality = a.classification ? classifications[a.classification] : 0
  const bQuality = b.classification ? classifications[b.classification] : 0
  const date = (item: RevenueEvidence) => Date.parse(asOf(item) ?? "") || 0
  return Number(b.eligibility === "current") - Number(a.eligibility === "current") ||
    Number(b.monthlyUsd !== null && b.identity?.match === "verified") - Number(a.monthlyUsd !== null && a.identity?.match === "verified") ||
    Number(b.classification !== "estimated") - Number(a.classification !== "estimated") ||
    // Prefer recent reporting windows over annual averages when evidence is otherwise adequate.
    Number(a.measurement === "annual-total") - Number(b.measurement === "annual-total") ||
    bQuality - aQuality || date(b) - date(a)
}

const band = (amount: number) => amount < 10_000 ? "below" : amount > 50_000 ? "above" : "within"

export function findRevenueConflicts(observations: RevenueEvidence[], now: number) {
  const comparable = observations.filter(item => (item.eligibility === "current" || item.eligibility === "refresh-required") && item.monthlyUsd !== null)
  const conflicts: EvidenceConflict[] = []
  for (const [index, item] of comparable.entries()) {
    for (const other of comparable.slice(index + 1)) {
      if (item.eligibility !== "current" && other.eligibility !== "current") continue
      const scope = (value: RevenueEvidence) => {
        if (!value.identity?.website) return "/"
        try { return new URL(value.identity.website).pathname.replace(/\/$/, "") || "/" } catch { return undefined }
      }
      if (asOf(item) && asOf(item) === asOf(other) && item.measurement === other.measurement &&
        item.identity?.domain === other.identity?.domain && scope(item) === scope(other) &&
        Math.abs(item.monthlyUsd! - other.monthlyUsd!) / Math.max(1, item.monthlyUsd!, other.monthlyUsd!) >= 0.2) {
        conflicts.push({ kind: "revenue", previous: item, incoming: other, detectedAt: new Date(now).toISOString() })
      }
    }
  }
  return conflicts.slice(0, 4)
}

export function rankRevenue(observations: RevenueEvidence[], now: number, fx: Record<string, number>): RevenueResult {
  if (!observations.length) return { qualification: "insufficient", evidence: null }
  const all = [...new Map(observations.filter(item => item.measurement).map(item => [revenueObservationKey(item), normalizeRevenue(item, now, fx)])).values()]
    .sort(compareEvidence)
  const evidence = all.find(item => item.identity?.match === "verified" && item.identity.scope !== "portfolio") ?? null
  if (!evidence) return { qualification: "insufficient", evidence: null, observations: all.length ? all.slice(0, 16) : undefined }
  const conflicts = findRevenueConflicts(all, now)
  const history = all.find(item => item.eligibility === "historical" && item.monthlyUsd !== null)
  const overlaps = all.some(item => item.eligibility === "estimated" && item.monthlyUsd !== null &&
    item.monthlyUsd <= 50_000 && (item.monthlyUsdHigh ?? item.monthlyUsd) >= 10_000)
  return {
    qualification: evidence.eligibility === "current" && evidence.monthlyUsd !== null && !conflicts.length ? band(evidence.monthlyUsd) : "insufficient",
    evidence, observations: all.slice(0, 16), conflicts: conflicts.length ? conflicts.slice(0, 4) : undefined,
    historicalQualification: history ? band(history.monthlyUsd!) : undefined,
    uncertainty: conflicts.length ? "conflicting-observations" : overlaps && evidence.eligibility !== "current" ? "estimate-overlaps" : undefined,
  }
}
