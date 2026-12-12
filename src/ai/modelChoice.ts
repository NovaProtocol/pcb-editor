import { AUTO_CHOICE, describeManagedModel, type ReasoningEffort } from "@cherryblossom/ai-models"
import { AUTO_MODEL, type Settings } from "../store/settings"

// Auto is ours rather than the provider's own auto router, which picks from any model unless a plugin narrows it (the
// proxy refuses plugins), meters by a model known only once it answers, and may switch model between the rounds of
// one request, writing the prompt cache again each time.

export interface ModelChoice {
  model: string
  effort: ReasoningEffort
  auto: boolean
}

export function autoChoice(models: readonly string[]): ModelChoice | null {
  if (!models.length) return null
  if (models.includes(AUTO_CHOICE.model)) return { ...AUTO_CHOICE, auto: true }
  return { model: models[0], effort: describeManagedModel(models[0]).defaultEffort, auto: true }
}

/** The user's effort for the model while the model still offers it, and the model's own default otherwise. */
export function effortFor(settings: Pick<Settings, "efforts">, model: string): ReasoningEffort {
  const { efforts, defaultEffort } = describeManagedModel(model)
  const picked = settings.efforts[model]
  return picked && efforts.includes(picked) ? picked : defaultEffort
}

export function chooseModel(models: readonly string[], settings: Pick<Settings, "model" | "efforts">): ModelChoice | null {
  if (settings.model !== AUTO_MODEL && models.includes(settings.model)) return { model: settings.model, effort: effortFor(settings, settings.model), auto: false }
  return autoChoice(models)
}

/** What a request asks of the model for its effort: room for the reply, and how long to think within it. */
export interface Thinking {
  max_tokens: number
  reasoning: { effort: ReasoningEffort }
}

/**
 * The proxy's ceiling on `max_tokens`, at every effort.
 * Thinking and the reply share it, and a ceiling costs nothing until it's spent: 32k at high once left a batch of
 * connections 6k and cut it off. 64k is what Anthropic found right for long agentic turns on Opus 5.5.
 */
const MAX_TOKENS = 64_000

/**
 * The effort alone says how long to think, as in Claude Code: Claude 5.5 thinks adaptively, and the provider ignores a
 * `reasoning.max_tokens` budget on it (the request would run at the model's default effort); GPT and Gemini take
 * the effort as their own.
 */
export function thinkingFor({ effort }: Pick<ModelChoice, "effort">): Thinking {
  return { max_tokens: MAX_TOKENS, reasoning: { effort } }
}
