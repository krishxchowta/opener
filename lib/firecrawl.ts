import { creditRate, reserveUsage, type UsageDetails } from "./usage"

export const reportPdfPageLimit = 4

type FirecrawlPayload = { success?: boolean; creditsUsed?: number; id?: string; jobId?: string; data?: unknown }

export function firecrawlBilling(status: number, payload: FirecrawlPayload | null, tariff: number | undefined, usable = true): UsageDetails {
  const completed = status >= 200 && status < 300 && payload?.success === true
  const credits = payload?.creditsUsed
  if (typeof credits === "number" && Number.isFinite(credits) && credits >= 0) {
    return { credits, status: completed && usable ? "completed" : "failed", billingBasis: "reported_credits" }
  }
  if (completed && tariff !== undefined) return { credits: tariff, status: usable ? "completed" : "failed", billingBasis: "tariff_estimate" }
  if ([400, 401, 402, 403, 422, 429].includes(status) && !payload?.jobId && !payload?.id) {
    return { credits: 0, status: "failed", billingBasis: "rejected" }
  }
  return { status: "uncertain", billingBasis: "unresolved" }
}

export async function requestFirecrawl<T extends FirecrawlPayload>(options: {
  operation: "search" | "scrape" | "revenue_pdf"
  body: Record<string, unknown>
  ceiling: number
  tariff: (data: T) => number | undefined
  signal: AbortSignal
  onDispatch?: () => void
  onEstimate?: (inr: number | null) => void
}) {
  const key = process.env.FIRECRAWL_API_KEY
  if (!key) throw new Error("Firecrawl is not configured.")
  options.signal.throwIfAborted()
  const rate = creditRate("firecrawl")
  const settle = await reserveUsage({ provider: "firecrawl", operation: options.operation, ceiling: options.ceiling * rate })
  if (options.signal.aborted) {
    await settle({ status: "failed", credits: 0, estimate: 0, billingBasis: "rejected" })
    options.signal.throwIfAborted()
  }
  options.onDispatch?.()
  let response: Response
  let payload: T | null
  try {
    response = await fetch(`${process.env.FIRECRAWL_BASE_URL || "https://api.firecrawl.dev"}/v2/${options.operation === "search" ? "search" : "scrape"}`, {
      method: "POST", redirect: "error", signal: options.signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(options.body),
    })
    payload = await response.json().catch(() => null) as T | null
  } catch (error) {
    await settle({ status: "uncertain", billingBasis: "unresolved" })
    throw error
  }
  const metadata = payload?.data as { scrape_id?: string; markdown?: string; metadata?: { scrapeId?: string; statusCode?: number } } | undefined
  const usable = options.operation === "search" || Boolean(metadata?.markdown && (metadata.metadata?.statusCode ?? 200) < 400)
  const billing = firecrawlBilling(response.status, payload, payload?.success ? options.tariff(payload) : undefined, usable)
  await settle({ ...billing, httpStatus: response.status,
    providerId: payload?.id || payload?.jobId || metadata?.scrape_id || metadata?.metadata?.scrapeId || response.headers.get("x-request-id") || undefined,
    estimate: billing.credits === undefined ? undefined : billing.credits * rate,
  })
  options.onEstimate?.(billing.credits === undefined ? null : billing.credits * rate)
  if (!response.ok || !payload?.success) throw new Error(`Firecrawl ${options.operation} is unavailable.`)
  return { payload, credits: billing.credits ?? null }
}

export function firecrawlScrapeOptions(url: string, timeout: number, pdf = false) {
  return {
    url, timeout, onlyMainContent: true, formats: pdf ? ["markdown"] : ["markdown", "links"],
    parsers: pdf ? [{ type: "pdf", maxPages: reportPdfPageLimit }] : [],
  }
}
