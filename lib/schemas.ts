import { z } from "zod"

const sourceIds = z.array(z.string().min(1)).min(1).max(3)

export const researchResultSchema = z.object({
  companyName: z.string().min(1).max(120),
  summary: z.string().min(1).max(500),
  product: z.string().min(1).max(500),
  customers: z.string().min(1).max(500),
  businessModel: z.string().min(1).max(500),
  signals: z.array(z.object({
    type: z.enum(["pricing", "product", "customer", "launch", "integration", "business-model", "other"]),
    fact: z.string().min(1).max(400),
    sourceIds,
  })).max(8),
  angle: z.string().min(1).max(600),
  opener: z.tuple([
    z.string().min(8).max(320),
    z.string().min(8).max(320),
    z.string().min(8).max(320),
  ]),
  citations: z.array(z.object({
    line: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    sourceIds,
    quote: z.string().min(12).max(260).optional(),
    excerptIndex: z.number().int().min(1).max(1000).optional(),
  })).min(1).max(6),
  confidence: z.enum(["high", "medium", "low"]),
}).strict()

export const researchRequestSchema = z.object({
  url: z.string().min(1).max(2048),
  provider: z.enum(["auto", "aicredits", "ollama"]).default("auto"),
  model: z.string().max(200).optional(),
  contactPolicy: z.enum(["standard", "enhanced", "direct-email"]).default("standard"),
  prioritizeFounderEmail: z.boolean().optional(),
  contactBudgetInr: z.number().finite().min(0).max(100).optional(),
})

export const refineRequestSchema = z.object({
  demoRefineGrant: z.string().max(64).optional(),
  instruction: z.string().min(2).max(1000),
  mode: z.enum(["refine", "explain", "email"]).default("refine"),
  provider: z.enum(["auto", "aicredits", "ollama"]).default("auto"),
  model: z.string().max(200).optional(),
  currentOpener: z.tuple([z.string().max(800), z.string().max(800), z.string().max(800)]),
  previousRefinements: z.array(z.string().max(1000)).max(6).optional(),
  research: researchResultSchema,
  sources: z.array(z.object({
    id: z.string().max(120),
    index: z.number(),
    url: z.string().url(),
    title: z.string().max(350),
    favicon: z.string().max(2048),
    excerpt: z.string().max(1200),
    content: z.string().max(18_000),
    provider: z.enum(["firecrawl", "direct"]),
    cacheHit: z.boolean(),
    publishedAt: z.string().max(100).optional(),
  })).min(1).max(5),
})

