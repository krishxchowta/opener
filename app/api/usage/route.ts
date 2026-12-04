import { demoSetting, isPublicDemo, mayReadOperations } from "@/lib/public-demo"
import { usageLedger } from "@/lib/usage"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" }
  if (!mayReadOperations(request)) return Response.json({ error: "Budget and usage are private." }, { status: 403, headers })
  try {
    const usage = await usageLedger().summary()
    if (!isPublicDemo()) return Response.json(usage, { headers })
    const budget = Math.min(usage.budget, demoSetting("OPENER_DEMO_MONTHLY_INR", 150, 500))
    const maxWorkflow = Math.min(usage.maxWorkflow, demoSetting("OPENER_DEMO_WORKFLOW_INR", 3, 5))
    return Response.json({ ...usage, budget, maxWorkflow,
      remaining: Math.max(0, budget - usage.spent - usage.held), exceeded: usage.spent > budget }, { headers })
  } catch {
    return Response.json({ error: "Usage history is unavailable." }, { status: 503, headers })
  }
}
