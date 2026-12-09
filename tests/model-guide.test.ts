import { describe, expect, it } from 'vitest'
import { displayName, formatParameters, modelGuide, TIER_LABELS } from '../src/shared/model-guide'
import { NVIDIA_SELECTION, OPENAI_SELECTION } from '../src/main/providers/openai-models'

// What the Anthropic integration offers (SELECTABLE_MODELS in anthropic.ts).
const ANTHROPIC = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-fable-5-1', 'claude-haiku-4-5', 'claude-sonnet-4-6']
const OFFERED = [...ANTHROPIC, ...OPENAI_SELECTION, ...NVIDIA_SELECTION]

describe('guia de modelos', () => {
  it('names every model the built-in integrations offer, with its maker and the kind of work it suits', () => {
    for (const id of OFFERED) {
      const guide = modelGuide(id)
      expect(guide, id).not.toBeNull()
      expect(guide!.name, id).toBeTruthy()
      expect(guide!.maker, id).toBeTruthy()
      expect(Object.keys(TIER_LABELS), id).toContain(guide!.tier)
    }
  })

  it('gives sizes only where the maker published them', () => {
    for (const id of NVIDIA_SELECTION) expect(modelGuide(id)!.parameters?.total, id).toBeGreaterThan(0)
    for (const id of [...ANTHROPIC, ...OPENAI_SELECTION]) expect(modelGuide(id)!.parameters, id).toBeUndefined()
    expect(modelGuide('nvidia/nemotron-3-ultra-550b-a55b')!.parameters).toEqual({ total: 550, active: 55 })
  })

  it('writes the size the way people say it', () => {
    expect(formatParameters({ total: 2800, active: 104 })).toBe('2,8 tri de parâmetros, 104 bi ativos')
    expect(formatParameters({ total: 1000, active: 52 })).toBe('1 tri de parâmetros, 52 bi ativos')
    expect(formatParameters({ total: 33, active: 3 })).toBe('33 bi de parâmetros, 3 bi ativos')
    expect(formatParameters({ total: 70 })).toBe('70 bi de parâmetros')
    expect(formatParameters(undefined)).toBe('parâmetros não divulgados')
  })

  it('keeps the best-for line to one row of the picker, as a sentence', () => {
    for (const id of [...OFFERED, 'gemini-3.8-flash', 'gemini-3.8-flash-lite', 'gemini-3.1-pro-preview']) {
      const { bestFor } = modelGuide(id)!
      expect(bestFor.length, id).toBeLessThanOrEqual(110)
      expect(bestFor, id).toMatch(/^[A-ZÁÉÍÓÚ].*\.$/)
    }
  })

  it('sorts each line from routine to complex work', () => {
    expect(modelGuide('claude-haiku-5-5')!.tier).toBe('routine')
    expect(modelGuide('claude-sonnet-5-5')!.tier).toBe('general')
    expect(modelGuide('claude-opus-5-5')!.tier).toBe('complex')
    expect(modelGuide('gpt-6-luna')!.tier).toBe('routine')
    expect(modelGuide('gpt-6.1-terra')!.tier).toBe('general')
    expect(modelGuide('gpt-6.1-sol')!.tier).toBe('complex')
  })

  it('finds the same model behind a provider prefix, a date snapshot or a variant suffix', () => {
    const sonnet = modelGuide('claude-sonnet-5-5')
    expect(modelGuide('anthropic/claude-sonnet-5-5')).toEqual(sonnet)
    expect(modelGuide('claude-haiku-4-5-20261001')?.name).toBe('Claude Haiku 4.5')
    expect(modelGuide('moonshotai/kimi-k3.1-pro:free')?.name).toBe('Kimi K3.1 Pro')
    expect(modelGuide('Claude-Opus-5-5')?.name).toBe('Claude Opus 5.5')
  })

  it('tells close names apart', () => {
    expect(modelGuide('claude-opus-5')).toBeNull()
    expect(modelGuide('gpt-6-sol')).toBeNull()
    expect(modelGuide('gpt-5.6-mini')).toBeNull()
    expect(modelGuide('gpt-6.1-sol')?.name).toBe('GPT-6.1 Sol')
    expect(modelGuide('gemini-3.8-flash-lite')).toMatchObject({ maker: 'Google', tier: 'routine' })
    expect(modelGuide('models/gemini-3.8-flash')).toMatchObject({ maker: 'Google', tier: 'general' })
    expect(modelGuide('gemini-3.1-pro-preview')).toMatchObject({ maker: 'Google', tier: 'complex' })
  })

  it('has nothing to say about models it does not know', () => {
    expect(modelGuide('chat-mock')).toBeNull()
    expect(modelGuide('nvidia/cosmos-reason2-8b')).toBeNull()
  })

  it('names a model only when the provider gave its bare id', () => {
    expect(displayName('nvidia/nemotron-3-ultra-550b-a55b', 'nvidia/nemotron-3-ultra-550b-a55b')).toBe('Nemotron 3 Ultra')
    expect(displayName('gpt-6-luna', 'gpt-6-luna')).toBe('GPT-6 Luna')
    // The provider's own name always wins.
    expect(displayName('claude-opus-5-5', 'Claude Opus 5.5 (beta)')).toBe('Claude Opus 5.5 (beta)')
    // Gemini tiers have no fixed name: the API's displayName stays.
    expect(displayName('gemini-3.8-flash', 'gemini-3.8-flash')).toBe('gemini-3.8-flash')
    expect(displayName('chat-mock', 'chat-mock')).toBe('chat-mock')
  })
})
