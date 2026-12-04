import { isPublicDemo } from "@/lib/public-demo"

export const dynamic = "force-dynamic"

export async function GET() {
  if (isPublicDemo()) return Response.json({ connected: false, models: [] }, { status: 403 })
  const baseUrl = process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434"
  try {
    const response = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(2_500), cache: "no-store" })
    if (!response.ok) throw new Error("Unavailable")
    const payload = await response.json() as { models?: { name: string; size?: number }[] }
    return Response.json({ connected: true, baseUrl, models: payload.models || [] })
  } catch {
    return Response.json({ connected: false, baseUrl, models: [] })
  }
}
