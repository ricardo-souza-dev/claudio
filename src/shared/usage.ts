import { modelKey, type Compaction, type Message, type ModelInfo, type ModelPricing, type ModelRef, type Usage } from './types'

export interface UsageSummary {
  input: number
  output: number
  cached: number
  /** Tokens the next request will carry, as of the last response. */
  context: number
  /** Estimated US dollars, counting only models whose prices are known. */
  cost: number
  /** False when some model in the conversation has no known price. */
  costComplete: boolean
}

export type EffectivePrice = Omit<ModelPricing, 'tiers'>

/** The prices that apply to a prompt of this size: a larger prompt can fall in a dearer tier. */
export function effectivePrice(price: ModelPricing, promptTokens: number): EffectivePrice {
  const { tiers, ...base } = price
  const tier = tiers?.findLast((candidate) => promptTokens > candidate.above)
  if (!tier) return base
  return { input: tier.input, output: tier.output, cacheRead: tier.cacheRead ?? base.cacheRead, cacheWrite: tier.cacheWrite ?? base.cacheWrite }
}

/**
 * Estimated US dollars for one response, from prices per million tokens. `input` counts every
 * prompt token, so cached reads and cache writes are taken out of it and priced on their own.
 */
export function usageCost(usage: Usage, price: ModelPricing): number {
  const rate = effectivePrice(price, usage.input)
  const cached = usage.cached ?? 0
  const written = usage.cacheWrite ?? 0
  const fresh = Math.max(0, usage.input - cached - written)
  return (fresh * rate.input + cached * (rate.cacheRead ?? rate.input) + written * (rate.cacheWrite ?? rate.input) + usage.output * rate.output) / 1_000_000
}

/** Every adapter reports `input` as all prompt tokens, cached or not, so one formula fits all. */
export function summarizeUsage(messages: Message[], models: ModelInfo[], compactions: Compaction[] = []): UsageSummary {
  const prices = new Map(models.map((model) => [modelKey(model), model.pricing]))
  const summary: UsageSummary = { input: 0, output: 0, cached: 0, context: 0, cost: 0, costComplete: true }

  const count = (model: ModelRef | undefined, usage: Usage): void => {
    const cached = usage.cached ?? 0
    summary.input += usage.input
    summary.output += usage.output
    summary.cached += cached
    const price = model ? prices.get(modelKey(model)) : undefined
    if (!price) {
      summary.costComplete = false
      return
    }
    summary.cost += usageCost(usage, price)
  }

  for (const message of messages) {
    if (message.role !== 'assistant') continue
    if (message.usage) {
      count(message.model, message.usage)
      if (!message.excluded) summary.context = message.usage.input + message.usage.output
    }
  }
  // The summary calls cost money too, and a summary makes the context smaller than the last
  // response said, until the next response reports the real size.
  for (const compaction of compactions) if (compaction.usage) count(compaction.model, compaction.usage)
  const last = compactions.at(-1)
  if (last && !messages.slice(last.messageCount).some((message) => message.role === 'assistant' && message.usage && !message.excluded)) {
    summary.context = last.contextAfter
  }
  return summary
}

/** Anthropic's default cache life, and the shortest known: assumed for providers that don't say. */
const SHORT_CACHE_LIFE_MS = 5 * 60_000
/** OpenAI's minimum cache life from GPT-5.6 on, refreshed by each read. Older models keep 5 to 10 minutes. */
const OPENAI_CACHE_LIFE_MS = 30 * 60_000

/** GPT-5.6, GPT-6 and later: `gpt-` followed by a version at or above 5.6. */
function isGpt56OrLater(id: string): boolean {
  const version = /^gpt-(\d+)(?:\.(\d+))?/.exec(id)
  if (!version) return false
  const major = Number(version[1])
  return major > 5 || (major === 5 && Number(version[2] ?? 0) >= 6)
}

/**
 * How long a provider keeps a prompt cache after it is used. After this, the next request is
 * expected to write the whole prompt again. Only OpenAI's own service is known to keep it longer.
 */
export function cacheLifeMs(model: ModelRef): number {
  return model.provider === 'openai' && isGpt56OrLater(model.id) ? OPENAI_CACHE_LIFE_MS : SHORT_CACHE_LIFE_MS
}

/** What the next request can read from a provider's cache: the prompt of the last answer. */
export interface PromptCache {
  /** Caches belong to one model: another model starts without it. */
  model: ModelRef
  /** When that answer arrived. Caches expire some minutes after their last use. */
  at: number
  /** That answer's prompt, which the next request repeats as its prefix. */
  tokens: number
}

/**
 * The cache the last answer left, when its provider showed that it caches (it reported tokens read
 * from or written to the cache). A compaction after that answer changes the prefix, so then none.
 */
export function promptCacheOf(messages: Message[], compactions: Compaction[] = []): PromptCache | null {
  const last = messages.findLast((message) => message.role === 'assistant' && message.usage && !message.excluded)
  if (!last?.usage || !last.model || !(last.usage.cached || last.usage.cacheWrite)) return null
  if (compactions.some((compaction) => compaction.createdAt >= last.createdAt)) return null
  return { model: last.model, at: last.createdAt, tokens: last.usage.input }
}

/** A dearer price tier that the conversation is in or about to enter. */
export interface TierNotice {
  /** The tier applies to prompts above this many tokens. */
  above: number
  input: number
  output: number
  /** The tier's input price as a multiple of the base one, when the base is known. */
  factor: number | null
  /** True when the conversation is already past it. */
  crossed: boolean
}

/** From this share of the way to a tier, the person is told before crossing it. */
const TIER_WARNING_AT = 0.8

/** The next dearer tier once the context is near it, or else the dearest one it already passed. */
export function tierNotice(price: ModelPricing, contextTokens: number): TierNotice | null {
  const tiers = price.tiers ?? []
  const ahead = tiers.find((tier) => contextTokens <= tier.above && contextTokens >= tier.above * TIER_WARNING_AT)
  const passed = tiers.findLast((tier) => contextTokens > tier.above)
  const tier = ahead ?? passed
  if (!tier) return null
  return { above: tier.above, input: tier.input, output: tier.output, factor: price.input > 0 ? tier.input / price.input : null, crossed: tier === passed }
}

/** Output tokens of the work since the last user message. */
export function outputSinceLastUser(messages: Message[]): number {
  let total = 0
  for (const message of messages.toReversed()) {
    if (message.role === 'user') break
    if (message.role === 'assistant') total += message.usage?.output ?? 0
  }
  return total
}
