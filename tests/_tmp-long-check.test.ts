import { expect, it } from 'vitest'
import { longConversation, LONG_CONVERSATION_STEP, LONG_CONVERSATION_TOKENS } from '../src/shared/long-conversation'
import type { Message, ModelInfo } from '../src/shared/types'

const terra = { provider: 'openai', id: 'gpt-6.1-terra', label: 'Terra', pricing: { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25, tiers: [{ above: 272_000, input: 2, output: 7.5, cacheRead: 0.1 }] } } as unknown as ModelInfo
const messages: Message[] = [
  { id: 'u', role: 'user', createdAt: 1, parts: [{ type: 'text', text: 'oi' }] },
  { id: 'a', role: 'assistant', createdAt: 2, usage: { input: 7330, output: 32 }, parts: [{ type: 'text', text: 'ok' }] }
]

it('stays quiet below the threshold and speaks above it with real numbers', () => {
  expect(longConversation(messages, terra, LONG_CONVERSATION_TOKENS - 1)).toBeNull()
  const info = longConversation(messages, terra, 120_000)!
  expect(info.context).toBe(120_000)
  expect(info.rereadCost).toBeCloseTo(0.006, 6)
  expect(info.fresh).toBe(7330)
})

it('uses the dearer tier, falls back to input price, and knows nothing without a price', () => {
  expect(longConversation(messages, terra, 300_000)!.rereadCost).toBeCloseTo(0.03, 6)
  const noCache = { ...terra, pricing: { input: 2, output: 8 } } as unknown as ModelInfo
  expect(longConversation(messages, noCache, 100_000)!.rereadCost).toBeCloseTo(0.2, 6)
  expect(longConversation(messages, undefined, 100_000)!.rereadCost).toBeNull()
})

it('comes back after a dismissal only once the conversation grew a step more', () => {
  expect(longConversation(messages, terra, 90_000, 85_000)).toBeNull()
  expect(longConversation(messages, terra, 85_000 + LONG_CONVERSATION_STEP, 85_000)).not.toBeNull()
})

it('does not claim a fresh start when there is no answer to measure it', () => {
  expect(longConversation([], terra, 100_000)!.fresh).toBeNull()
})
