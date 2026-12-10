import { describe, expect, it } from 'vitest'
import { estimateTurn } from '../src/shared/auto-model'
import { trimCatalog } from '../src/main/model-facts'
import type { Compaction, Message, ModelInfo, ModelPricing, Usage } from '../src/shared/types'
import { effectivePrice, promptCacheOf, tierNotice, usageCost } from '../src/shared/usage'

const tiered: ModelPricing = {
  input: 3,
  output: 15,
  cacheRead: 0.3,
  cacheWrite: 3.75,
  tiers: [{ above: 200_000, input: 6, output: 22.5, cacheRead: 0.6 }]
}

describe('preço por faixa de contexto', () => {
  it('uses the base price up to the threshold and the tier above it', () => {
    expect(effectivePrice(tiered, 200_000)).toMatchObject({ input: 3, output: 15 })
    expect(effectivePrice(tiered, 200_001)).toMatchObject({ input: 6, output: 22.5, cacheRead: 0.6 })
  })

  it('keeps the base cache write price when the tier does not set one', () => {
    expect(effectivePrice(tiered, 300_000).cacheWrite).toBe(3.75)
  })

  it('picks the highest tier that applies', () => {
    const price: ModelPricing = {
      input: 1,
      output: 2,
      tiers: [
        { above: 100_000, input: 2, output: 4 },
        { above: 500_000, input: 3, output: 6 }
      ]
    }
    expect(effectivePrice(price, 50_000).input).toBe(1)
    expect(effectivePrice(price, 200_000).input).toBe(2)
    expect(effectivePrice(price, 600_000).input).toBe(3)
  })
})

describe('custo de um uso', () => {
  it('charges cache reads and cache writes at their own prices', () => {
    // 1000 prompt tokens: 600 read from cache, 100 written, 300 fresh.
    const cost = usageCost({ input: 1000, output: 200, cached: 600, cacheWrite: 100 }, tiered)
    expect(cost).toBeCloseTo((300 * 3 + 600 * 0.3 + 100 * 3.75 + 200 * 15) / 1_000_000, 10)
  })

  it('charges the whole prompt at the dearer tier once it passes the threshold', () => {
    const cost = usageCost({ input: 250_000, output: 1000 }, tiered)
    expect(cost).toBeCloseTo((250_000 * 6 + 1000 * 22.5) / 1_000_000, 10)
  })

  it('falls back to the input price when the cache prices are unknown', () => {
    const cost = usageCost({ input: 1000, output: 0, cached: 500, cacheWrite: 100 }, { input: 2, output: 8 })
    expect(cost).toBeCloseTo(1000 * 2 / 1_000_000, 10)
  })
})

describe('estimativa de turno', () => {
  const model = (pricing: ModelPricing): ModelInfo => ({ id: 'm', provider: 'p', label: 'm', providerName: 'p', pricing })

  it('prices a big prompt at the tier that applies', () => {
    const small = estimateTurn(model(tiered), { text: 'oi', contextTokens: 1000 })
    const big = estimateTurn(model(tiered), { text: 'oi', contextTokens: 250_000 })
    expect(big.cost! / small.cost!).toBeGreaterThan(100)
    expect(big.cost!).toBeGreaterThan((250_000 * 6) / 1_000_000)
  })
})

describe('estimativa com o cache da conversa', () => {
  const opus: ModelInfo = { id: 'opus', provider: 'anthropic', label: 'Opus', providerName: 'Anthropic', pricing: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } }
  const sonnet: ModelInfo = { id: 'sonnet', provider: 'anthropic', label: 'Sonnet', providerName: 'Anthropic', pricing: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } }
  const now = 1_000_000_000
  // 150k of context makes it heavy work: 5000 tokens of answer. The last answer's prompt was 140k.
  const task = (cacheAt: number) => ({ text: 'oi', contextTokens: 150_000, cache: { model: { provider: 'anthropic', id: 'opus' }, at: cacheAt, tokens: 140_000 } })

  it('reads what the model holding the cache already has, and writes the rest', () => {
    const warm = estimateTurn(opus, task(now - 60_000), now).cost!
    expect(warm).toBeCloseTo((140_000 * 0.2 + 10_001 * 5 + 5000 * 20) / 1_000_000, 6)
  })

  it('writes the whole prompt after a pause, after a switch, or with nothing known about the cache', () => {
    const cold = (150_001 * 5 + 5000 * 20) / 1_000_000
    expect(estimateTurn(opus, task(now - 6 * 60_000), now).cost!).toBeCloseTo(cold, 6)
    expect(estimateTurn(opus, { text: 'oi', contextTokens: 150_000 }, now).cost!).toBeCloseTo(cold, 6)
    const switched = estimateTurn(sonnet, task(now - 60_000), now).cost!
    expect(switched).toBeCloseTo((150_001 * 2.5 + 5000 * 10) / 1_000_000, 6)
    // Staying with the dearer model that holds the cache costs less than switching to the cheaper one.
    expect(estimateTurn(opus, task(now - 60_000), now).cost!).toBeLessThan(switched)
  })

  it('keeps OpenAI’s cache warm for 30 minutes from GPT-5.6 on, and 5 for older models', () => {
    const price = { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 }
    const gpt = (id: string): ModelInfo => ({ id, provider: 'openai', label: id, providerName: 'OpenAI', pricing: price })
    const after = (id: string, minutes: number) =>
      estimateTurn(gpt(id), { text: 'oi', contextTokens: 72_000, cache: { model: { provider: 'openai', id }, at: now - minutes * 60_000, tokens: 70_000 } }, now).cost!
    // Losing the cache writes again, at 1.25, the 70k it would have read at 0.05.
    const rewrite = (70_000 * (1.25 - 0.05)) / 1_000_000
    expect(after('gpt-6.1-terra', 20)).toBeCloseTo(after('gpt-6.1-terra', 1), 10)
    expect(after('gpt-6.1-terra', 31) - after('gpt-6.1-terra', 1)).toBeCloseTo(rewrite, 6)
    expect(after('gpt-5.6', 20)).toBeCloseTo(after('gpt-5.6', 1), 10)
    expect(after('gpt-5.5', 20) - after('gpt-5.5', 1)).toBeCloseTo(rewrite, 6)
  })
})

describe('cache da conversa', () => {
  const ref = { provider: 'anthropic', id: 'opus' }
  const answer = (createdAt: number, usage: Usage, extra: Partial<Message> = {}): Message => ({ id: `a${createdAt}`, role: 'assistant', parts: [], createdAt, model: ref, usage, ...extra })

  it('is the last answer’s prompt, once the provider showed it caches', () => {
    expect(promptCacheOf([answer(10, { input: 5000, output: 100, cacheWrite: 5000 })])).toEqual({ model: ref, at: 10, tokens: 5000 })
    expect(promptCacheOf([answer(10, { input: 5000, output: 100 })])).toBeNull()
    expect(promptCacheOf([])).toBeNull()
  })

  it('skips refused answers, and is gone after a compaction', () => {
    const messages = [answer(10, { input: 5000, output: 100, cached: 4000 }), answer(20, { input: 6000, output: 10, cached: 5000 }, { excluded: true })]
    expect(promptCacheOf(messages)?.at).toBe(10)
    const compaction: Compaction = { upTo: 0, summary: 's', createdAt: 15, messageCount: 2, model: ref, contextAfter: 100 }
    expect(promptCacheOf(messages, [compaction])).toBeNull()
  })
})

describe('aviso de faixa de preço', () => {
  const haiku: ModelPricing = { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, tiers: [{ above: 100_000, input: 0.5, output: 2.5 }] }

  it('warns from 80% of the way to a dearer tier, and after crossing it', () => {
    expect(tierNotice(haiku, 79_999)).toBeNull()
    expect(tierNotice(haiku, 80_000)).toMatchObject({ above: 100_000, input: 0.5, crossed: false })
    expect(tierNotice(haiku, 80_000)!.factor).toBeCloseTo(5, 6)
    expect(tierNotice(haiku, 100_000)).toMatchObject({ crossed: false })
    expect(tierNotice(haiku, 100_001)).toMatchObject({ above: 100_000, crossed: true })
    expect(tierNotice({ input: 1, output: 2 }, 500_000)).toBeNull()
  })

  it('points at the next tier when one is passed and another is near', () => {
    const two: ModelPricing = { input: 1, output: 2, tiers: [{ above: 100_000, input: 2, output: 4 }, { above: 500_000, input: 3, output: 6 }] }
    expect(tierNotice(two, 450_000)).toMatchObject({ above: 500_000, crossed: false, factor: 3 })
    expect(tierNotice(two, 200_000)).toMatchObject({ above: 100_000, crossed: true, factor: 2 })
  })
})

describe('catálogo: faixas e escrita de cache', () => {
  it('reads cache_write and tiers', () => {
    const trimmed = trimCatalog({
      anthropic: {
        models: {
          a: {
            limit: { context: 1_000_000, output: 64_000 },
            cost: {
              input: 3,
              output: 15,
              cache_read: 0.3,
              cache_write: 3.75,
              tiers: [{ tier: { type: 'context', size: 200_000 }, input: 6, output: 22.5, cache_read: 0.6, cache_write: 7.5 }]
            }
          }
        }
      }
    })
    expect(trimmed.anthropic.a.pricing).toEqual({
      input: 3,
      output: 15,
      cacheRead: 0.3,
      cacheWrite: 3.75,
      tiers: [{ above: 200_000, input: 6, output: 22.5, cacheRead: 0.6, cacheWrite: 7.5 }]
    })
  })

  it('understands the older context_over_200k shape', () => {
    const trimmed = trimCatalog({
      google: { models: { g: { cost: { input: 1, output: 4, context_over_200k: { input: 2, output: 8 } } } } }
    })
    expect(trimmed.google.g.pricing?.tiers).toEqual([{ above: 200_000, input: 2, output: 8, cacheRead: undefined, cacheWrite: undefined }])
  })

  it('ignores tiers with missing prices', () => {
    const trimmed = trimCatalog({ x: { models: { m: { cost: { input: 1, output: 2, tiers: [{ tier: { type: 'context', size: 100 }, input: 3 }] } } } } })
    expect(trimmed.x.m.pricing?.tiers).toBeUndefined()
  })
})
