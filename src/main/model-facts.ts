import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ModelPricing, PriceTier, Protocol } from '../shared/types'

const DEFAULT_URL = 'https://models.dev/api.json'
const CACHE_FILE = 'model-facts.json'
const MAX_AGE_MS = 24 * 60 * 60 * 1000
const FETCH_TIMEOUT_MS = 30_000

/** Where a provider's name differs between this app's catalog and the public one. */
const CATALOG_NAMES: Record<string, string> = { together: 'togetherai' }

export interface ModelFacts {
  context?: number
  output?: number
  pricing?: ModelPricing
  reasoning?: boolean
  tools?: boolean
  imageInput?: boolean
  released?: string
  textOutput: boolean
}

/** Bumped when what is kept from the catalog changes, so an older saved copy is fetched again. */
const FACTS_VERSION = 2

interface FactsFile {
  version?: number
  fetchedAt: number
  providers: Record<string, Record<string, ModelFacts>>
}

const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

/** Prices that kick in for larger prompts: the catalog's `tiers`, or its older `context_over_200k`. */
function tiersOf(cost: any): PriceTier[] | undefined {
  const tiers: PriceTier[] = []
  for (const tier of Array.isArray(cost?.tiers) ? cost.tiers : []) {
    const above = tier?.tier?.type === 'context' ? num(tier.tier.size) : undefined
    const input = num(tier?.input)
    const output = num(tier?.output)
    if (above !== undefined && input !== undefined && output !== undefined) tiers.push({ above, input, output, cacheRead: num(tier.cache_read), cacheWrite: num(tier.cache_write) })
  }
  if (tiers.length === 0 && cost?.context_over_200k) {
    const input = num(cost.context_over_200k.input)
    const output = num(cost.context_over_200k.output)
    if (input !== undefined && output !== undefined) tiers.push({ above: 200_000, input, output, cacheRead: num(cost.context_over_200k.cache_read), cacheWrite: num(cost.context_over_200k.cache_write) })
  }
  return tiers.length > 0 ? tiers.sort((a, b) => a.above - b.above) : undefined
}

/** Keeps only what is used: the public file is several megabytes. */
export function trimCatalog(raw: unknown): FactsFile['providers'] {
  const providers: FactsFile['providers'] = {}
  for (const [providerId, provider] of Object.entries((raw ?? {}) as Record<string, { models?: Record<string, any> }>)) {
    if (!provider?.models) continue
    const models: Record<string, ModelFacts> = {}
    for (const [modelId, entry] of Object.entries(provider.models)) {
      const cost = entry?.cost
      models[modelId] = {
        context: typeof entry?.limit?.context === 'number' ? entry.limit.context : undefined,
        output: typeof entry?.limit?.output === 'number' ? entry.limit.output : undefined,
        pricing:
          typeof cost?.input === 'number' && typeof cost?.output === 'number'
            ? { input: cost.input, output: cost.output, cacheRead: num(cost.cache_read), cacheWrite: num(cost.cache_write), tiers: tiersOf(cost) }
            : undefined,
        reasoning: typeof entry?.reasoning === 'boolean' ? entry.reasoning : undefined,
        tools: typeof entry?.tool_call === 'boolean' ? entry.tool_call : undefined,
        imageInput: Array.isArray(entry?.modalities?.input) ? entry.modalities.input.includes('image') : undefined,
        released: typeof entry?.release_date === 'string' ? entry.release_date : undefined,
        textOutput: !Array.isArray(entry?.modalities?.output) || entry.modalities.output.includes('text')
      }
    }
    providers[providerId] = models
  }
  return providers
}

/**
 * Context limits, prices and capabilities from models.dev, a public open-source catalog.
 * Several provider APIs don't report these. It only ever improves what is shown and how
 * "Automático" chooses: without it (offline, or the site is down) everything still works.
 */
export class ModelFactsStore {
  private providers: FactsFile['providers'] = {}
  private byModelId = new Map<string, ModelFacts>()

  constructor(
    private dir: string,
    private url = process.env.CLAUDIO_MODEL_FACTS_URL || DEFAULT_URL,
    private onUpdated: () => void = () => undefined
  ) {}

  private adopt(providers: FactsFile['providers']): void {
    this.providers = providers
    this.byModelId = new Map()
    for (const models of Object.values(providers)) {
      for (const [id, facts] of Object.entries(models)) {
        // Prefer an entry with a price: resellers and aggregators often leave it out.
        if (!this.byModelId.get(id)?.pricing) this.byModelId.set(id, facts)
      }
    }
  }

  async load(): Promise<void> {
    const file = path.join(this.dir, CACHE_FILE)
    const cached = await readFile(file, 'utf8')
      .then((text) => JSON.parse(text) as FactsFile)
      .catch(() => null)
    if (cached?.providers) this.adopt(cached.providers)
    if (cached && cached.version === FACTS_VERSION && Date.now() - cached.fetchedAt < MAX_AGE_MS) return
    void this.refresh(file)
  }

  private async refresh(file: string): Promise<void> {
    try {
      const response = await fetch(this.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
      if (!response.ok) return
      const providers = trimCatalog(await response.json())
      if (Object.keys(providers).length === 0) return
      this.adopt(providers)
      await mkdir(this.dir, { recursive: true })
      await writeFile(file, JSON.stringify({ version: FACTS_VERSION, fetchedAt: Date.now(), providers } satisfies FactsFile))
      this.onUpdated()
    } catch {
      // Offline, or the catalog is unavailable: keep what we have and try again next launch.
    }
  }

  lookup(providerId: string, modelId: string): ModelFacts | undefined {
    const name = CATALOG_NAMES[providerId] ?? providerId
    return this.providers[name]?.[modelId] ?? this.byModelId.get(modelId)
  }
}

/** Reasoning models from these protocols accept these levels. Anthropic reports its own. */
export function defaultEfforts(protocol: Protocol, reasoning: boolean | undefined): ('low' | 'medium' | 'high')[] | undefined {
  return protocol !== 'anthropic' && reasoning ? ['low', 'medium', 'high'] : undefined
}
