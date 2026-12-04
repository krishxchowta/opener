import { mayReadOperations } from "@/lib/public-demo"
import { usageLedger } from "@/lib/usage"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" }
  if (!mayReadOperations(request)) return Response.json({ error: "Budget and usage are private." }, { status: 403, headers })
  try {
    return Response.json(await usageLedger().summary(), { headers })
  } catch {
    return Response.json({ error: "Usage history is unavailable." }, { status: 503, headers })
  }
}
