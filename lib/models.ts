import { BoundedTtlCache } from "./cache"
import type { ModelOption } from "./types"

type AICreditsModel = {
  id: string
  name?: string
  description?: string
  context_length?: number
  input_cost_per_token_inr?: number
  output_cost_per_token_inr?: number
  cached_input_cost_per_token_inr?: number
  mode?: string
  is_active?: boolean
  endpoints?: string[]
  output_modalities?: string[]
}

const catalogCache = new BoundedTtlCache<ModelOption[]>(1, 10 * 60_000)

export const DEFAULT_AICREDITS_MODEL = process.env.AICREDITS_DEFAULT_MODEL || "openai/gpt-6-luna"
export const DEFAULT_AICREDITS_FALLBACK_MODEL = process.env.AICREDITS_FALLBACK_MODEL || "anthropic/claude-haiku-5.5"

export async function getAICreditsModels() {
  const cached = catalogCache.get("models")
  if (cached) return cached
  const catalogUrl = process.env.AICREDITS_MODELS_URL || "https://api.aicredits.in/api/models"
  const response = await fetch(catalogUrl, { signal: AbortSignal.timeout(8_000), next: { revalidate: 600 } })
  if (!response.ok) throw new Error("AICredits model catalog is unavailable.")
  const payload = await response.json() as { data?: AICreditsModel[] }
  const models = (payload.data || [])
    .filter(model => model.is_active !== false && model.mode === "chat" && model.endpoints?.includes("/v1/chat/completions") && model.output_modalities?.includes("text"))
    .map(model => ({
      id: model.id,
      name: model.name || model.id,
      description: model.description,
      contextLength: model.context_length,
      inputCostPerTokenInr: model.input_cost_per_token_inr,
      outputCostPerTokenInr: model.output_cost_per_token_inr,
      cachedInputCostPerTokenInr: model.cached_input_cost_per_token_inr,
    }))
  catalogCache.set("models", models)
  return models
}

export function resolveCatalogModel(models: ModelOption[], reportedId: string, requestedId: string) {
  const exact = models.find(model => model.id === reportedId)
  if (exact || reportedId.includes("/")) return exact

  const aliases = models.filter(model => model.id.split("/").at(-1) === reportedId)
  return aliases.find(model => model.id === requestedId) ?? (aliases.length === 1 ? aliases[0] : undefined)
}

export async function getModelOption(reportedId: string, requestedId: string) {
  try { return resolveCatalogModel(await getAICreditsModels(), reportedId, requestedId) } catch { return undefined }
}

export function selectCuratedModels(models: ModelOption[]) {
  const preferred = [
    DEFAULT_AICREDITS_MODEL,
    DEFAULT_AICREDITS_FALLBACK_MODEL,
    "google/gemini-3.8-flash",
    "deepseek/deepseek-v4.1-flash",
    "openai/gpt-6.1-sol",
  ]
  return preferred.map(id => models.find(model => model.id === id)).filter((model): model is ModelOption => Boolean(model))
}
