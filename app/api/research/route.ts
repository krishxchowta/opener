import { companyWebsiteInput } from "@/lib/company-website"
import { checkDemoQuota, isPublicDemo, issueDemoRefineGrant, readJson, RequestBodyError, sameOrigin } from "@/lib/public-demo"
import { NextRequest } from "next/server"
import { researchRequestSchema } from "@/lib/schemas"
import { researchWebsite } from "@/lib/extraction"
import { assertCloudModel, compressEvidence, InferenceError, synthesizeResearch } from "@/lib/inference"
import { canonicalUrl, UnsafeUrlError } from "@/lib/url-security"
import type { ResearchStage, ResearchState, StreamEvent } from "@/lib/types"
import { attachVerification, discoverRecipient } from "@/lib/contact-discovery"
import { normalizedHost, type EvidencePage } from "@/lib/contact-evidence"
import { researchRevenue } from "@/lib/revenue"
import { BudgetError, ResearchBusyError, usageLedger, withContactBudget, withUsage } from "@/lib/usage"
import { cachedOrGenerate, pruneResearchData, ResearchCache, saveResearch, saveSupplement, saveWorkflowStages } from "@/lib/research-store"
import type { ContactDiscovery } from "@/lib/contact-types"
import type { RevenueResult } from "@/lib/revenue"
import { createHash } from "node:crypto"

export const runtime = "nodejs"
export const maxDuration = 60
const cache = new ResearchCache<Awaited<ReturnType<typeof synthesizeResearch>>>("opener", 150, 12 * 60 * 60_000)
const active = new Set<string>()

function encode(event: StreamEvent) {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)
}

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return Response.json({ error: "Invalid request origin." }, { status: 403 })
  let input: unknown
  try { input = await readJson(request, 8192) } catch (error) {
    if (error instanceof RequestBodyError) return Response.json({ error: error.message }, { status: error.status })
    return Response.json({ error: "Invalid JSON request." }, { status: 400 })
  }
  const parsed = researchRequestSchema.safeParse(input)
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message || "Invalid request." }, { status: 400 })
  const website = companyWebsiteInput(parsed.data.url)
  if (!website.url) return Response.json({ error: website.error }, { status: 400 })
  const demo = isPublicDemo()
  if (demo && (parsed.data.provider === "ollama" || parsed.data.contactPolicy && parsed.data.contactPolicy !== "standard")) {
    return Response.json({ error: "The demo uses cloud inference and standard contact research." }, { status: 403 })
  }
  const provider = parsed.data.provider === "ollama" ? "ollama" : "aicredits"
  let key: string
  let workflow: string
  try {
    const url = canonicalUrl(website.url)
    key = JSON.stringify([url, provider, parsed.data.model])
    if (active.has(key)) return Response.json({ error: "Research for this website and model is already running." }, { status: 409 })
    if (active.size >= 8) return Response.json({ error: "Research is busy. Try again shortly." }, { status: 429 })
    active.add(key)
    try {
      const limited = await checkDemoQuota(request)
      if (limited) { active.delete(key); return limited }
      workflow = await usageLedger().start("research", false, createHash("sha256").update(key).digest("hex"))
    } catch (error) {
      active.delete(key)
      throw error
    }
  } catch (error) {
    if (error instanceof UnsafeUrlError) return Response.json({ error: error.message }, { status: 400 })
    if (error instanceof ResearchBusyError) return Response.json({ error: error.message }, { status: 409 })
    if (error instanceof BudgetError) return Response.json({ code: error.code, error: error.message }, { status: 402 })
    return Response.json({ error: "Usage tracking is unavailable. Research has paused." }, { status: 503 })
  }

  const cancellation = new AbortController()
  const signal = AbortSignal.any([request.signal, cancellation.signal])
  const runSignal = AbortSignal.any([signal, AbortSignal.timeout(54_000)])
  const stream = new ReadableStream({
    cancel() { cancellation.abort() },
    async start(controller) {
      const send = (event: StreamEvent) => {
        if (!signal.aborted) controller.enqueue(encode(event))
      }
      const startedAt = Date.now()
      let completed = false
      let finalized = false
      const processing = new Set<ResearchStage>()
      const states: Partial<Record<ResearchStage, ResearchState>> = {}
      const stage = (name: ResearchStage, state: ResearchState, message?: string) => {
        states[name] = state
        if (state === "processing") processing.add(name)
        else processing.delete(name)
        send({ type: "stage", stage: name, state, message })
      }
      try {
        for (const name of ["website", "company", "opener", "founder", "email", "revenue", "final"] as const) stage(name, "pending")
        const checkCloud = () => provider === "aicredits" ? assertCloudModel(parsed.data.model) : Promise.resolve()
        const extraction = await withUsage(workflow, "website", () => researchWebsite(website.url.href, runSignal, source => {
          const { content: _content, links: _links, ...safeSource } = source
          send({ type: "source", source: safeSource })
        }, {
          beforePaid: checkCloud,
          onRead: () => { if (states.website !== "processing") stage("website", "processing") },
        }))
        const stalePages = extraction.pages.some(page => page.freshness === "stale")
        stage("website", stalePages || extraction.failedPages > 0 ? "partial" : extraction.pages.every(page => page.cacheHit) ? "cached" : "completed",
          stalePages ? "A website refresh failed. Earlier source material was retained." : undefined)
        runSignal.throwIfAborted()
        stage("company", "processing")
        const evidence = compressEvidence(extraction.pages)
        const digest = createHash("sha256").update(JSON.stringify([key, extraction.companyName, evidence.map(page => [page.id, page.content])])).digest("hex")
        stage("company", "completed")
        const resolved = await cachedOrGenerate(cache, digest, async () => {
          await checkCloud()
          runSignal.throwIfAborted()
          stage("opener", "processing")
          return withUsage(workflow, "opener", () => synthesizeResearch(evidence, provider, parsed.data.model, runSignal, extraction.companyName))
        }, stalePages)
        if (!resolved) {
          stage("opener", "unavailable")
          throw new InferenceError("The website could not be refreshed and no saved draft matches the available evidence.", "stale_evidence", true)
        }
        const { value: generated, cached } = resolved
        const result = {
            workflowId: workflow,
          cached,
            research: generated.data,
            sources: extraction.pages,
            metrics: {
              inputTokens: cached ? 0 : generated.usage.inputTokens,
              outputTokens: cached ? 0 : generated.usage.outputTokens,
              totalTokens: cached ? 0 : generated.usage.totalTokens,
              inferenceCalls: cached ? 0 : generated.usage.calls,
              model: generated.usage.model,
              estimatedInferenceCostInr: cached ? 0 : generated.usage.estimatedCostInr,
              reportedInferenceCostInr: cached ? null : generated.usage.reportedCostInr,
              extractionCost: extraction.extractionCost,
              latencyMs: Date.now() - startedAt,
              pagesResearched: extraction.pages.length,
              cacheHits: extraction.pages.filter(page => page.cacheHit).length,
            },
        }
        await saveResearch(workflow, extraction.homepage, result)
        stage("opener", cached ? "cached" : "completed")
        send({ type: "complete", result: { ...result, demoRefineGrant: issueDemoRefineGrant(result.sources) } })
        completed = true
        const company = extraction.companyName || generated.data.companyName
        const publishContact = async (contact: ContactDiscovery) => {
          const preserved = await saveSupplement(workflow, extraction.homepage, "contact", contact).catch(() => contact)
          if (preserved.freshness === "stale") {
            if (preserved.founder) stage("founder", "partial", "Earlier founder evidence was retained.")
            if (preserved.recipient) stage("email", "partial", "Earlier contact evidence was retained.")
          }
          const present = contact.recipient?.email === preserved.recipient?.email
            ? { ...preserved, verificationToken: contact.verificationToken }
            : await attachVerification(preserved, undefined, runSignal)
          const { founderResearch: _founderResearch, ...publicContact } = present
          if (demo && publicContact.recipient?.origin !== "published") delete publicContact.verificationToken
          send({ type: "contact", contact: publicContact })
        }
        const sharedEvidence = Promise.withResolvers<EvidencePage[]>()
        const contactTask = withUsage(workflow, "founder", () => withContactBudget(demo && parsed.data.prioritizeFounderEmail ? 3 : parsed.data.contactBudgetInr, () => discoverRecipient({
          homepage: extraction.homepage,
          contactLinks: extraction.contactLinks,
          company,
          pages: extraction.pages,
          signal: runSignal,
          provider,
          policy: parsed.data.contactPolicy,
          prioritizeFounderEmail: parsed.data.prioritizeFounderEmail,
          workflow,
          onStage: stage,
          onEvidence: sharedEvidence.resolve,
        }))).then(publishContact).catch(async () => {
          if (states.founder === "pending" || processing.has("founder")) stage("founder", "failed")
          stage("email", "failed")
          await publishContact({ founder: null, recipient: null })
        }).finally(() => sharedEvidence.resolve([]))
        const publishRevenue = async (result: RevenueResult, error?: unknown) => {
          const preserved = await saveSupplement(workflow, extraction.homepage, "revenue", result).catch(() => result)
          stage("revenue", preserved.freshness === "stale" ? "partial" : error instanceof BudgetError || preserved.researchIssue === "budget" ? "skipped" : error ? "failed"
            : preserved.freshness === "cached" ? "cached" : preserved.qualification === "insufficient" ? "unavailable" : "completed",
          preserved.freshness === "stale" ? "Earlier revenue evidence was retained." : error instanceof BudgetError ? error.message : preserved.researchIssue === "budget" ? "The research budget could not cover another revenue lookup." : undefined)
          const { observations: _observations, conflicts: _conflicts, ...publicRevenue } = preserved
          send({ type: "revenue", result: publicRevenue })
        }
        const revenueTask = withUsage(workflow, "revenue", async () => researchRevenue(extraction.pages, extraction.revenueLinks, company, normalizedHost(extraction.homepage), runSignal,
          () => { if (states.revenue !== "processing") stage("revenue", "processing") }, sharedEvidence.promise, extraction.homepage, extraction.pages[0]?.url ?? extraction.homepage))
          .then(result => publishRevenue(result)).catch(error => {
            return publishRevenue({ qualification: "insufficient", evidence: null }, error)
          })
        await Promise.all([contactTask, revenueTask])
        stage("final", "processing")
        await saveWorkflowStages(workflow, { ...states, final: "completed" }).catch(() => console.warn("Opener could not persist stage outcomes."))
        await usageLedger().finish(workflow, "completed")
        finalized = true
        stage("final", "completed")
        await pruneResearchData()
      } catch (error) {
        if (signal.aborted) return
        for (const name of processing) stage(name, "failed")
        if (states.opener === "pending" && states.website !== "failed") stage("opener", error instanceof BudgetError ? "skipped" : "failed")
        for (const name of Object.keys(states) as ResearchStage[]) if (states[name] === "pending") stage(name, "skipped")
        await saveWorkflowStages(workflow, states).catch(() => undefined)
        if (error instanceof BudgetError) {
          send({ type: "error", code: error.code, message: error.message, retryable: false })
        } else if (error instanceof InferenceError) {
          send({ type: "error", code: error.code, message: error.message, retryable: error.retryable })
        } else if (error instanceof UnsafeUrlError) {
          send({ type: "error", code: "invalid_url", message: error.message, retryable: false })
        } else {
          send({ type: "error", code: "research_failed", message: runSignal.aborted ? "Research timed out." : "We couldn’t retrieve enough reliable company information.", retryable: true })
        }
      } finally {
        try { if (!finalized) await usageLedger().finish(workflow, completed ? "completed" : signal.aborted ? "cancelled" : "failed") } catch {
          console.warn("Opener could not persist the workflow's terminal status.")
        } finally {
          active.delete(key)
          if (!cancellation.signal.aborted) controller.close()
        }
      }
    },
  })

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  })
}
