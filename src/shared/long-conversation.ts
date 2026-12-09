import { effectivePrice } from './usage'
import type { Message, ModelInfo } from './types'

/**
 * From this size, sending the history again was about half of what each answer cost, in real
 * conversations with GPT-6.1 (measured 2026-12-09). Below it, starting over saves little.
 */
export const LONG_CONVERSATION_TOKENS = 80_000
/** Once dismissed, the notice comes back only after the conversation grows this much more. */
export const LONG_CONVERSATION_STEP = 40_000

export interface LongConversation {
  /** The prompt of the last answer, which the next one sends again. */
  context: number
  /** What sending it again costs on each answer, at the cache price. Null when the price is unknown. */
  rereadCost: number | null
  /** The first prompt of this conversation: about what a new one in the same project starts with. */
  fresh: number | null
}

/**
 * When the conversation has grown enough that each answer pays mostly to read it again. Every
 * answer sends the whole history, so a new conversation for a new subject costs a fraction.
 * `dismissedAt` is the size at which the person last dismissed the notice, if they did.
 */
export function longConversation(messages: Message[], model: ModelInfo | undefined, context: number, dismissedAt: number | null = null): LongConversation | null {
  if (context < LONG_CONVERSATION_TOKENS) return null
  if (dismissedAt !== null && context < dismissedAt + LONG_CONVERSATION_STEP) return null
  const first = messages.find((message) => message.role === 'assistant' && message.usage)?.usage?.input ?? null
  const price = model?.pricing ? effectivePrice(model.pricing, context) : null
  return {
    context,
    rereadCost: price ? (context * (price.cacheRead ?? price.input)) / 1_000_000 : null,
    fresh: first !== null && first < context ? first : null
  }
}
