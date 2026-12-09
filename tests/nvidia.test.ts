import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Effort, ModelInfo } from '../src/shared/types'
import { ModelFactsStore } from '../src/main/model-facts'
import { ModelDirectory } from '../src/main/models'
import { createAdapter, PROVIDER_CATALOG } from '../src/main/providers/catalog'
import { outputLimit } from '../src/main/providers/openai-chat'
import { ProviderError, type ProviderConnection } from '../src/main/providers/types'
import { SettingsStore, type Vault } from '../src/main/store'

// What https://integrate.api.nvidia.com/v1/models answered on 2026-12-09, without a key.
const LISTED = [
  'bigcode/starcoder2-15b', 'fastino/gliner2-pii', 'google/gemma-3-12b-it', 'google/gemma-3-4b-it',
  'minimaxai/minimax-m3.1-flash', 'mistralai/mistral-large-4-1t-a52b', 'moonshotai/kimi-k3.1-pro',
  'nvidia/ai-synthetic-video-detector', 'nvidia/cosmos-reason2-8b', 'nvidia/embed-qa-4', 'nvidia/ising-calibration-1.5-31b',
  'nvidia/llama-3.1-nemoguard-8b-topic-control', 'nvidia/llama-3.1-nemotron-safety-guard-8b-v3',
  'nvidia/llama-3.2-nemoretriever-1b-vlm-embed-v1', 'nvidia/llama-3.2-nv-embedqa-1b-v1',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'nvidia/nemotron-3-ultra-550b-a55b', 'nvidia/nemotron-3.5-bolt-e4b',
  'nvidia/nemotron-3.5-content-safety', 'nvidia/nemotron-3.5-embed-1b', 'nvidia/nemotron-3.5-embed-8b',
  'nvidia/nemotron-3.5-lightning-30b-a3b', 'nvidia/nemotron-3.5-super-vl-120b-a12b', 'nvidia/nv-embedqa-mistral-7b-v2',
  'nvidia/nvclip', 'nvidia/riva-translate-4b-instruct-v2', 'perplexity-ai/pplx-decider-v1.3', 'poolside/laguna-xs-2.1',
  'snowflake/arctic-embed-l', 'stepfun-ai/step-5-preview', 'thinkingmachines/inkling-2-mini',
  'thinkingmachines/inkling-2-small', 'z-ai/glm-5.3-flash'
]

const NOT_CHAT = [
  'fastino/gliner2-pii', 'nvidia/ai-synthetic-video-detector', 'nvidia/embed-qa-4', 'nvidia/llama-3.1-nemoguard-8b-topic-control',
  'nvidia/llama-3.1-nemotron-safety-guard-8b-v3', 'nvidia/llama-3.2-nemoretriever-1b-vlm-embed-v1',
  'nvidia/llama-3.2-nv-embedqa-1b-v1', 'nvidia/nemotron-3.5-content-safety', 'nvidia/nemotron-3.5-embed-1b',
  'nvidia/nemotron-3.5-embed-8b', 'nvidia/nv-embedqa-mistral-7b-v2', 'nvidia/nvclip', 'nvidia/riva-translate-4b-instruct-v2',
  'snowflake/arctic-embed-l'
]

const ULTRA = 'nvidia/nemotron-3-ultra-550b-a55b'

// The strongest for development work, from their makers' own descriptions.
const CURATED = [
  'moonshotai/kimi-k3.1-pro', ULTRA, 'mistralai/mistral-large-4-1t-a52b', 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'thinkingmachines/inkling-2-small', 'z-ai/glm-5.3-flash', 'poolside/laguna-xs-2.1'
]

// The models.dev entries in use, as the catalog had them on 2026-12-09.
const CATALOG = {
  nvidia: {
    models: {
      [ULTRA]: { limit: { context: 1000000, output: 65536 }, cost: { input: 0, output: 0 }, reasoning: true, tool_call: true, modalities: { input: ['text'], output: ['text'] } },
      'nvidia/ising-calibration-1.5-31b': { limit: { context: 262144, output: 32768 }, cost: { input: 0, output: 0 }, reasoning: false, tool_call: false, modalities: { input: ['text', 'image'], output: ['text'] } }
    }
  }
}

const vault: Vault = { encrypt: async (text) => text, decrypt: async (text) => text }

describe('provedor NVIDIA', () => {
  let server: Server
  let baseUrl: string
  let dir: string
  let bodies: Record<string, any>[]
  /** What the local /models answers. */
  let listed: string[]
  /** Answers a chat request with an error instead of a stream, when set. */
  let refuse: ((body: Record<string, any>) => { status: number; body: unknown } | null) | null

  const read = (request: IncomingMessage): Promise<string> =>
    new Promise((resolve) => {
      let text = ''
      request.on('data', (chunk) => (text += chunk))
      request.on('end', () => resolve(text))
    })

  beforeEach(async () => {
    bodies = []
    refuse = null
    listed = LISTED
    dir = await mkdtemp(path.join(tmpdir(), 'claudio-nvidia-'))
    server = createServer(async (request, response) => {
      if (request.url?.endsWith('/models')) {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ object: 'list', data: listed.map((id) => ({ id, object: 'model', owned_by: id.split('/')[0] })) }))
        return
      }
      const body = JSON.parse(await read(request))
      bodies.push(body)
      const refusal = refuse?.(body)
      if (refusal) {
        response.writeHead(refusal.status, { 'content-type': 'application/json' })
        response.end(JSON.stringify(refusal.body))
        return
      }
      const chunk = (choices: unknown[], extra: object = {}) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: body.model, choices, ...extra })}\n\n`
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(
        chunk([{ index: 0, delta: { role: 'assistant', reasoning_content: 'Pensando.' }, finish_reason: null }]) +
          chunk([{ index: 0, delta: { content: 'Pronto.' }, finish_reason: 'stop' }]) +
          chunk([], { usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } }) +
          'data: [DONE]\n\n'
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  })

  afterEach(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  })

  /** The real settings store, with NVIDIA pointed at the local server: its quirks still apply. */
  async function settings(): Promise<SettingsStore> {
    const store = new SettingsStore(dir, vault, {})
    await store.load()
    await store.setBaseUrl('nvidia', baseUrl)
    await store.setKey('nvidia', 'nvapi-teste')
    return store
  }

  async function facts(): Promise<ModelFactsStore> {
    const url = `data:application/json,${encodeURIComponent(JSON.stringify(CATALOG))}`
    return new Promise((resolve) => {
      const store: ModelFactsStore = new ModelFactsStore(dir, url, () => resolve(store))
      void store.load()
    })
  }

  async function ask(model: Partial<ModelInfo> & { id: string }, effort?: Effort) {
    const connection = (await (await settings()).connection('nvidia')) as ProviderConnection
    const info: ModelInfo = { provider: 'nvidia', providerName: 'NVIDIA', label: model.id, ...model }
    return createAdapter(connection).stream(
      { model: info, system: 'Seja breve.', messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'oi' }], createdAt: 1 }], tools: [{ name: 'read_file', description: 'Lê um arquivo.', schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }], replayRaw: true, effort, signal: new AbortController().signal },
      () => {}
    )
  }

  it('is a ready provider on the official endpoint, with its own key variable and key page', () => {
    const nvidia = PROVIDER_CATALOG.find((provider) => provider.id === 'nvidia')
    expect(nvidia).toMatchObject({
      name: 'NVIDIA',
      protocol: 'openai-chat',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      envKey: 'NVIDIA_API_KEY',
      keyUrl: 'https://build.nvidia.com/settings/api-keys'
    })
  })

  it('uses NVIDIA_API_KEY only on the official endpoint', async () => {
    const store = new SettingsStore(dir, vault, { NVIDIA_API_KEY: 'nvapi-ambiente' })
    await store.load()
    expect((await store.connection('nvidia'))?.apiKey).toBe('nvapi-ambiente')
    await store.setBaseUrl('nvidia', baseUrl)
    expect((await store.connection('nvidia'))?.apiKey).toBeNull()
  })

  it('lists only the curated development models, out of the 33 NVIDIA answers', async () => {
    const connection = (await (await settings()).connection('nvidia')) as ProviderConnection
    const ids = (await createAdapter(connection).listModels()).map((model) => model.id)
    expect(ids.sort()).toEqual([...CURATED].sort())
    expect(CURATED.every((id) => LISTED.includes(id))).toBe(true)
  })

  it('keeps the curated models NVIDIA still lists, and the whole chat list when it lists none of them', async () => {
    const connection = (await (await settings()).connection('nvidia')) as ProviderConnection
    listed = [ULTRA, 'google/gemma-3-4b-it', 'nvidia/embed-qa-4']
    expect((await createAdapter(connection).listModels()).map((model) => model.id)).toEqual([ULTRA])
    // Renamed models leave the provider usable rather than empty, still without embeddings and classifiers.
    listed = LISTED.filter((id) => !CURATED.includes(id))
    const ids = (await createAdapter(connection).listModels()).map((model) => model.id)
    expect(ids.sort()).toEqual(listed.filter((id) => !NOT_CHAT.includes(id)).sort())
  })

  it('leaves custom providers on NVIDIA\'s endpoint uncurated', async () => {
    const custom: ProviderConnection = { id: 'custom-nvidia', name: 'Meu NVIDIA', protocol: 'openai-chat', baseUrl, official: false, apiKey: 'x' }
    const ids = (await createAdapter(custom).listModels()).map((model) => model.id)
    expect(ids.sort()).toEqual(LISTED.filter((id) => !NOT_CHAT.includes(id)).sort())
  })

  it('fills in context, free price and only the effort levels NVIDIA accepts, from the catalog', async () => {
    // The catalog answers once per folder, so both directories share it.
    const catalog = await facts()
    const directory = new ModelDirectory(await settings(), catalog)
    const { models } = await directory.list()
    const ultra = models.find((model) => model.provider === 'nvidia' && model.id === ULTRA)!
    // NVIDIA lists bare ids; the readable name comes from Claudio's model guide.
    expect(ultra).toMatchObject({ label: 'Nemotron 3 Ultra', contextWindow: 1000000, maxOutput: 65536, pricing: { input: 0, output: 0 }, reasoning: true, supportsTools: true, efforts: ['medium', 'high'] })
    // No reasoning, no effort control: nothing to send. Listed alone, it comes back through the fallback.
    listed = ['nvidia/ising-calibration-1.5-31b']
    const alone = (await new ModelDirectory(await settings(), catalog).list()).models
    expect(alone.map((model) => model.id)).toEqual(['nvidia/ising-calibration-1.5-31b'])
    expect(alone[0].efforts).toBeUndefined()
  })

  it('sends the closest accepted effort and asks for 32k output tokens, or less when the model writes less', async () => {
    const result = await ask({ id: ULTRA, maxOutput: 65536, efforts: ['medium', 'high'] }, 'low')
    expect(bodies[0]).toMatchObject({ model: ULTRA, reasoning_effort: 'medium', max_tokens: 32768, stream: true, stream_options: { include_usage: true } })
    expect(bodies[0].tools[0].function.name).toBe('read_file')
    expect(result.parts).toEqual([{ type: 'reasoning', text: 'Pensando.' }, { type: 'text', text: 'Pronto.' }])
    expect(result.usage).toMatchObject({ input: 12, output: 3 })

    await ask({ id: ULTRA, efforts: ['medium', 'high'] }, 'max')
    expect(bodies[1]).toMatchObject({ reasoning_effort: 'high', max_tokens: 32768 })

    await ask({ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b', maxOutput: 8192 })
    expect(bodies[2].max_tokens).toBe(8192)
    expect(bodies[2].reasoning_effort).toBeUndefined()
  })

  it('asks again without the output limit when the model refuses it, and only then', async () => {
    refuse = (body) => (body.max_tokens > 4096 ? { status: 400, body: { error: { message: 'max_tokens must be less than or equal to 4096 for this model' } } } : null)
    const result = await ask({ id: 'google/gemma-3-4b-it' })
    expect(bodies.map((body) => body.max_tokens)).toEqual([32768, undefined])
    expect(result.parts).toContainEqual({ type: 'text', text: 'Pronto.' })

    bodies = []
    refuse = () => ({ status: 400, body: { error: { message: 'Unknown field: foo' } } })
    await expect(ask({ id: 'google/gemma-3-4b-it' })).rejects.toBeInstanceOf(ProviderError)
    expect(bodies).toHaveLength(1)
  })

  it('leaves other OpenAI-compatible servers without an output limit', () => {
    const plain: ProviderConnection = { id: 'groq', name: 'Groq', protocol: 'openai-chat', baseUrl, official: true, apiKey: 'x' }
    expect(outputLimit(plain, { provider: 'groq', providerName: 'Groq', id: 'm', label: 'm', maxOutput: 8192 })).toBeUndefined()
  })
})
