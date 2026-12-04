import { getAICreditsModels, selectCuratedModels } from "@/lib/models"

export const revalidate = 600

export async function GET() {
  try {
    const models = await getAICreditsModels()
    return Response.json({ configured: Boolean(process.env.AICREDITS_API_KEY), models: selectCuratedModels(models) })
  } catch {
    return Response.json({ configured: Boolean(process.env.AICREDITS_API_KEY), models: [], error: "The live AICredits model catalog is unavailable." })
  }
}
