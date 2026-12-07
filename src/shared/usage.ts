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

/** Output tokens of the work since the last user message. */
export function outputSinceLastUser(messages: Message[]): number {
  let total = 0
  for (const message of messages.toReversed()) {
    if (message.role === 'user') break
    if (message.role === 'assistant') total += message.usage?.output ?? 0
  }
  return total
}
