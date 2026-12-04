import { isPublicDemo } from "./public-demo"
import { open } from "node:fs/promises"
import { z } from "zod"
import { normalizedHost } from "./contact-evidence"
import { normalizeRevenue, revenueDate, type RevenueEvidence } from "./revenue-evidence"

export function trustMrrProfile(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || normalizedHost(url.href) !== "trustmrr.com" || url.username || url.password || url.port) return undefined
    const slug = /^\/startup\/([a-z0-9-]{1,100})(?:\.md)?\/?$/.exec(url.pathname)?.[1]
    if (slug) return `https://trustmrr.com/startup/${slug}`
  } catch { /* Ignore unrelated URLs. */ }
}

const fullDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => revenueDate(value) === value)
const supplied = z.array(z.object({
  targetDomain: z.string().min(3).max(253),
  profileUrl: z.string().max(250).refine(value => Boolean(trustMrrProfile(value))),
  website: z.string().max(500),
  name: z.string().min(1).max(120),
  scope: z.enum(["product", "company", "portfolio", "unknown"]),
  classification: z.enum(["payment-provider-backed", "third-party reported", "estimated"]),
  method: z.string().min(8).max(200),
  quote: z.string().min(8).max(425),
  paymentProvider: z.enum(["stripe", "lemonsqueezy", "polar", "revenuecat", "dodopayment", "paddle", "superwall", "appstore", "creem", "whop", "shopify"]).optional(),
  updatedAt: fullDate.optional(),
  reportedAt: fullDate.optional(),
  retrievedAt: fullDate,
  periodStart: fullDate.optional(),
  periodEnd: fullDate.optional(),
  measurement: z.enum(["mrr", "arr", "trailing-30-day", "calendar-month", "monthly-total", "annual-total", "lifetime", "one-time"]),
  amount: z.number().finite().nonnegative(),
  currency: z.string().regex(/^[A-Z]{3}$/),
})).max(100)

const pathOf = (value: string) => new URL(value).pathname.replace(/\/+$/, "") || "/"

export function matchTrustMrrWebsite(website: string, verifiedUrl: string) {
  try {
    const listed = new URL(website)
    const target = new URL(verifiedUrl)
    if (listed.username || listed.password || listed.port || listed.search ||
      !["https:", "http:"].includes(listed.protocol) || normalizedHost(listed.href) !== normalizedHost(target.href)) return false
    const listedPath = pathOf(listed.href)
    // On a shared host, two different product paths do not establish identity.
    return listedPath === "/" ? pathOf(target.href) === "/" : pathOf(target.href) === listedPath
  } catch { return false }
}

export function suppliedTrustMrrEvidence(payload: unknown, companyUrl: string, now: number, fx: Record<string, number>): RevenueEvidence[] {
  if (!Array.isArray(payload) || payload.length > 100) return []
  const domain = normalizedHost(companyUrl)
  return payload.flatMap(input => {
    const parsed = supplied.element.safeParse(input)
    if (!parsed.success) return []
    const record = parsed.data
    if (record.targetDomain !== domain || Date.parse(record.retrievedAt) > now ||
      record.classification === "payment-provider-backed" && !record.paymentProvider ||
      record.reportedAt && record.reportedAt > record.retrievedAt ||
      record.updatedAt && record.updatedAt > record.retrievedAt ||
      record.periodEnd && (record.periodEnd > record.retrievedAt || record.periodStart && record.periodStart > record.periodEnd) ||
      record.periodStart && record.periodStart > record.retrievedAt) return []
    const { website, name, measurement, amount, currency, retrievedAt, updatedAt, periodStart, periodEnd, quote, method, classification } = record
    const annual = measurement === "arr" || measurement === "annual-total"
    const identity = {
      domain, name, website, scope: record.scope === "unknown" ? "portfolio" as const : record.scope,
      match: matchTrustMrrWebsite(website, companyUrl) && (record.scope === "product" || record.scope === "company") ? "verified" as const : "ambiguous" as const,
    }
    return [normalizeRevenue({
      url: trustMrrProfile(record.profileUrl)!, title: `TrustMRR · ${name}`, quote,
      amount, currency, classification, measurement, method: `Manually supplied · ${record.paymentProvider ? `${record.paymentProvider} connection · ` : ""}${method}`,
      metric: measurement === "mrr" || measurement === "arr" ? "recurring" : "total",
      period: annual ? "annual" : measurement === "lifetime" || measurement === "one-time" ? "other" : "monthly",
      basis: classification === "estimated" ? "third-party estimate" : "reported disclosure",
      reportedAt: periodEnd ?? record.reportedAt, updatedAt, periodStart, periodEnd, retrievedAt, identity, monthlyUsd: null,
    }, now, fx)]
  })
}

export async function readSuppliedTrustMrrEvidence(companyUrl: string, now: number, fx: Record<string, number>) {
  // Operators supply entries only when their use in Opener is authorised. No TrustMRR request is sent.
  if (isPublicDemo()) return []
  const path = process.env.OPENER_TRUSTMRR_AUTHORIZED_EVIDENCE_FILE
  if (!path) return []
  const file = await open(path, "r").catch(() => undefined)
  if (!file) return []
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > 65_536) return []
    const buffer = Buffer.alloc(65_537)
    let read = 0
    while (read < buffer.length) {
      const { bytesRead } = await file.read(buffer, read, buffer.length - read, read)
      if (!bytesRead) break
      read += bytesRead
    }
    if (read >= buffer.length) return []
    return suppliedTrustMrrEvidence(JSON.parse(buffer.subarray(0, read).toString("utf8")), companyUrl, now, fx)
  } catch { return [] }
  finally { await file.close() }
}
