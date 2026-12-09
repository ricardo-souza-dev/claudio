import { describe, expect, it } from 'vitest'
import { displayName, modelGuide } from '../src/shared/model-guide'
import { NVIDIA_SELECTION, OPENAI_SELECTION } from '../src/main/providers/openai-models'

// What the Anthropic integration offers (SELECTABLE_MODELS in anthropic.ts).
const ANTHROPIC = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-fable-5-1', 'claude-haiku-4-5', 'claude-sonnet-4-6']

describe('guia de modelos', () => {
  it('describes every model the built-in integrations offer, with a name for the bare ids', () => {
    for (const id of [...ANTHROPIC, ...OPENAI_SELECTION, ...NVIDIA_SELECTION]) {
      const guide = modelGuide(id)
      expect(guide, id).not.toBeNull()
      expect(guide!.name, id).toBeTruthy()
    }
  })

  it('keeps each line short enough for one row of the picker, in sentences', () => {
    for (const id of [...ANTHROPIC, ...OPENAI_SELECTION, ...NVIDIA_SELECTION, 'gemini-3.8-flash', 'gemini-3.1-pro-preview']) {
      const guide = modelGuide(id)!
      expect(guide.bestFor.length, id).toBeLessThanOrEqual(110)
      expect(guide.summary.length, id).toBeLessThanOrEqual(160)
      expect(guide.summary, id).toMatch(/^[A-ZÁÉÍÓÚ].*\.$/)
      expect(guide.bestFor, id).toMatch(/^[A-ZÁÉÍÓÚ].*\.$/)
    }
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
    expect(modelGuide('gemini-3.8-flash-lite')?.summary).toContain('leve')
    expect(modelGuide('models/gemini-3.8-flash')?.summary).toContain('rápido')
    expect(modelGuide('gemini-3.1-pro-preview')?.summary).toContain('mais capaz')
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
