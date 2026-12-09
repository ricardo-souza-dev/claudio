import type OpenAI from 'openai'
import { displayName } from '../../shared/model-guide'
import type { ModelInfo } from '../../shared/types'
import { describeError, type ProviderConnection } from './types'

const NOT_TEXT =
  /embed|whisper|tts|transcri|moderation|dall-e|image|sora|video|realtime|audio|speech|rerank|instruct|davinci|babbage|guard|ocr|safety|nvclip|\bclip\b|\bpii\b|detector|retriever|reward/i

export function isTextModel(id: string): boolean {
  return !NOT_TEXT.test(id)
}

// Product curation only: availability and metadata still come from the API/catalog.
export const OPENAI_SELECTION: ReadonlySet<string> = new Set(['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-5.6'])

export function isSelectableOpenAiModel(id: string): boolean {
  return OPENAI_SELECTION.has(id)
}

// NVIDIA lists dozens of models, most of them small, old or made for other work (robotics, routing,
// calibration). These are the strongest for development work, from their makers' own descriptions
// (December 2026): coding agents for long tasks, vision for screenshots and two fast ones.
export const NVIDIA_SELECTION: ReadonlySet<string> = new Set([
  'moonshotai/kimi-k3.1-pro',
  'nvidia/nemotron-3-ultra-550b-a55b',
  'mistralai/mistral-large-4-1t-a52b',
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'thinkingmachines/inkling-2-small',
  'z-ai/glm-5.3-flash',
  'poolside/laguna-xs-2.1'
])

/**
 * Keeps only the curated models NVIDIA still lists. NVIDIA renames models often, so when none of
 * them is listed any more the whole text list comes back instead of an empty provider.
 */
export function curateNvidia(models: ModelInfo[]): ModelInfo[] {
  const chosen = models.filter((model) => NVIDIA_SELECTION.has(model.id))
  return chosen.length > 0 ? chosen : models
}

interface RawModel {
  id: string
  name?: string
  context_length?: number
  max_model_len?: number
  capabilities?: { completion_chat?: boolean }
}

/** Reads /models directly, because some OpenAI-compatible servers answer with a bare array. */
export async function listOpenAiStyleModels(
  client: OpenAI,
  connection: ProviderConnection,
  keep: (id: string) => boolean,
  signal?: AbortSignal
): Promise<ModelInfo[]> {
  try {
    // No retries: a local server that isn't running should not delay the whole list.
    const body = await client.get<RawModel[] | { data?: RawModel[] }>('/models', { signal, maxRetries: 0 })
    const list = Array.isArray(body) ? body : (body.data ?? [])
    return list
      .filter((model) => typeof model.id === 'string' && keep(model.id) && model.capabilities?.completion_chat !== false)
      .map((model) => ({
        provider: connection.id,
        providerName: connection.name,
        id: model.id,
        // Most of these servers list bare ids: Claudio's guide names the models it knows.
        label: model.name || displayName(model.id, model.id),
        contextWindow: model.context_length ?? model.max_model_len
      }))
      .sort((a, b) => a.label.localeCompare(b.label))
  } catch (error) {
    throw describeError(error, connection.name)
  }
}
