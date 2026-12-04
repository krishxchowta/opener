import type { ContactDiscovery } from "./contact-types"
import type { RevenueResult } from "./revenue"

export type ExtractionProvider = "firecrawl" | "direct"

export type SourcePage = {
  id: string
  index: number
  url: string
  title: string
  favicon: string
  excerpt: string
  content: string
  links?: string[]
  provider: ExtractionProvider
  cacheHit: boolean
  publishedAt?: string
  retrievedAt?: string
  freshness?: "fresh" | "cached" | "stale"
}

export type Citation = {
  line: 1 | 2 | 3
  sourceIds: string[]
  quote?: string
  excerptIndex?: number
}

export type BusinessSignal = {
  type: "pricing" | "product" | "customer" | "launch" | "integration" | "business-model" | "other"
  fact: string
  sourceIds: string[]
}

export type ResearchResult = {
  companyName: string
  summary: string
  product: string
  customers: string
  businessModel: string
  signals: BusinessSignal[]
  angle: string
  opener: [string, string, string]
  citations: Citation[]
  confidence: "high" | "medium" | "low"
}

export type UsageMetrics = {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  inferenceCalls: number
  model: string
  estimatedInferenceCostInr: number | null
  reportedInferenceCostInr: number | null
  extractionCost: number | null
  latencyMs: number
  pagesResearched: number
  cacheHits: number
}

export type WorkflowResult = {
  demoRefineGrant?: string
  workflowId?: string
  cached?: boolean
  research: ResearchResult
  sources: SourcePage[]
  metrics: UsageMetrics
}

export type StreamEvent =
  | { type: "status"; message: string }
  | { type: "source"; source: Omit<SourcePage, "content"> }
  | { type: "complete"; result: WorkflowResult }
  | { type: "contact"; contact: ContactDiscovery }
  | { type: "revenue"; result: RevenueResult }
  | { type: "stage"; stage: ResearchStage; state: ResearchState; message?: string }
  | { type: "error"; code: string; message: string; retryable: boolean }

export type ResearchStage = "website" | "company" | "founder" | "email" | "revenue" | "opener" | "final"
export type ResearchState = "pending" | "processing" | "completed" | "cached" | "skipped" | "partial" | "unavailable" | "failed"
export type EvidenceStamp = { retrievedAt?: string; freshness?: "fresh" | "cached" | "stale"; conflicts?: EvidenceConflict[] }
export type EvidenceConflict = { kind: "founder" | "email" | "revenue"; previous: unknown; incoming: unknown; detectedAt: string }

export type ModelOption = {
  id: string
  name: string
  description?: string
  contextLength?: number
  inputCostPerTokenInr?: number
  outputCostPerTokenInr?: number
  cachedInputCostPerTokenInr?: number
}
