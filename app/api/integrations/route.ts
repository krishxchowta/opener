import { isPublicDemo, readJson, RequestBodyError, sameOrigin } from "@/lib/public-demo"
import { NextRequest } from "next/server"
import { z } from "zod"
import { resolveHunterGrant } from "@/lib/hunter"
import { verifyHunterMailbox } from "@/lib/mailbox"
import { BudgetError } from "@/lib/usage"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 30

export function GET() {
  return Response.json({
    hunter: !isPublicDemo() && Boolean(process.env.HUNTER_API_KEY && process.env.HUNTER_CREDIT_INR?.trim()),
    firecrawl: Boolean(process.env.FIRECRAWL_API_KEY && process.env.FIRECRAWL_CREDIT_INR?.trim()),
    aicredits: Boolean(process.env.AICREDITS_API_KEY),
  }, { headers: { "Cache-Control": "no-store" } })
}

export async function POST(request: NextRequest) {
  if (isPublicDemo()) return Response.json({ error: "Mailbox verification is unavailable in the public demo." }, { status: 403 })
  if (!sameOrigin(request)) return Response.json({ error: "Invalid request origin." }, { status: 403 })
  const key = process.env.HUNTER_API_KEY
  if (!key) return Response.json({ error: "Hunter is not configured on this server." }, { status: 503 })
  let body: unknown
  try { body = await readJson(request, 2048) } catch (error) {
    if (error instanceof RequestBodyError) return Response.json({ error: error.message }, { status: error.status })
    return Response.json({ error: "Invalid verification request." }, { status: 400 })
  }
  const data = z.object({ token: z.string().min(1).max(600), refresh: z.boolean().optional() }).safeParse(body)
  const email = data.success ? resolveHunterGrant(data.data.token, key) : null
  if (!email) return Response.json({ error: "This verification request expired. Research the company again to refresh it." }, { status: 400 })
  try {
    const checked = await verifyHunterMailbox(email, key, { refresh: data.success && data.data.refresh, signal: request.signal })
    if (checked.verdict) return Response.json(checked)
    if (checked.blocked === "daily_limit" || checked.blocked === "in_progress") return Response.json({
      error: checked.blocked === "in_progress" ? "A mailbox check is still pending." : "Opener’s daily Hunter limit resets at midnight UTC.",
    }, { status: 429 })
    return Response.json({ error: "Verification is temporarily unavailable." }, { status: 503 })
  } catch (error) {
    if (error instanceof BudgetError) return Response.json({ error: error.message }, { status: 402 })
    return Response.json({ error: "Verification is temporarily unavailable." }, { status: 503 })
  }
}
