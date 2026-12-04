import { acceptsDemoRefineGrant, checkDemoQuota, isPublicDemo, readJson, RequestBodyError, sameOrigin } from "@/lib/public-demo"
import { NextRequest } from "next/server"
import { refineRequestSchema } from "@/lib/schemas"
import { InferenceError, refineWithContext } from "@/lib/inference"
import { composeEmailDraft } from "@/lib/email-draft"
import { BudgetError, ResearchBusyError, usageLedger, withUsage } from "@/lib/usage"
import { saveRefinement } from "@/lib/research-store"

export const runtime = "nodejs"
export const maxDuration = 60

export async function POST(request: NextRequest) {
  if (!sameOrigin(request)) return Response.json({ error: "Invalid request origin." }, { status: 403 })
  let workflow: string | undefined
  let completed = false
  try {
    const body = await readJson(request, 400_000)
    const parsed = refineRequestSchema.safeParse(body)
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message || "Invalid refinement request." }, { status: 400 })
    if (parsed.data.mode === "email") return Response.json({ data: composeEmailDraft(parsed.data.currentOpener), usage: null })
    if (isPublicDemo() && parsed.data.provider === "ollama") return Response.json({ error: "Local inference is unavailable in the public demo." }, { status: 403 })
    if (!acceptsDemoRefineGrant(parsed.data.demoRefineGrant, parsed.data.sources)) return Response.json({ error: "This demo draft has expired. Research the company again to refine it." }, { status: 403 })
    const limited = await checkDemoQuota(request)
    if (limited) return limited
    const provider = parsed.data.provider === "ollama" ? "ollama" : "aicredits"
    workflow = await usageLedger().start("refine", provider === "aicredits")
    const result = await withUsage(workflow, "opener", () => refineWithContext({
      ...parsed.data, mode: parsed.data.mode as "refine" | "explain", provider,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(50_000)]),
    }))
    await saveRefinement(workflow, result.data)
    completed = true
    return Response.json({ data: result.data, usage: result.usage })
  } catch (error) {
    if (error instanceof RequestBodyError) return Response.json({ error: error.message }, { status: error.status })
    if (error instanceof BudgetError) return Response.json({ error: error.message, code: error.code }, { status: 402 })
    if (error instanceof ResearchBusyError) return Response.json({ error: error.message }, { status: 429 })
    if (error instanceof InferenceError) return Response.json({ error: error.message, code: error.code }, { status: error.retryable ? 503 : 400 })
    return Response.json({ error: "Refinement failed. Your existing draft is still available." }, { status: 500 })
  } finally {
    if (workflow) {
      try { await usageLedger().finish(workflow, completed ? "completed" : request.signal.aborted ? "cancelled" : "failed") }
      catch { console.warn("Opener could not persist the refinement's terminal status.") }
    }
  }
}
