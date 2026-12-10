import { createHash, randomUUID } from 'node:crypto'
import { access, appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { SpendData, SpendRecord, SpendTask } from '../shared/spending'
import { isAppMessage, modelKey, NEW_THREAD_TITLE, summaryOf, type ModelRef, type ModelSpeed, type Message, type Preferences, type Protocol, type ProviderView, type Thread, type ThreadSummary, type Usage } from '../shared/types'
import { PROVIDER_CATALOG } from './providers/catalog'
import type { ProviderConnection } from './providers/types'
import type { McpServerConfig } from './tools/mcp'

export interface Vault {
  encrypt(text: string): Promise<string>
  decrypt(data: string): Promise<string>
}

interface CustomProvider {
  id: string
  name: string
  protocol: Protocol
  baseUrl: string
}

interface SettingsFile {
  keys: Record<string, string>
  baseUrls: Record<string, string>
  custom: CustomProvider[]
  /** Encrypted as a whole: env vars and headers usually hold tokens. */
  mcp: string | null
  prefs: Preferences
  /** How fast each model has been here, by model key. */
  speeds?: Record<string, ModelSpeed>
}

const MIN_OUTPUT_TO_MEASURE = 5
const MIN_GENERATING_MS = 50
/** Recent answers count more, so a provider that got faster or slower shows up quickly. */
const SPEED_SMOOTHING = 0.3

const EMPTY: SettingsFile = {
  keys: {},
  baseUrls: {},
  custom: [],
  mcp: null,
  prefs: { theme: 'system', memory: '', lastModel: null, permissionMode: 'ask', effort: null, autoModel: true, economyMode: true, warnCostUsd: 1 }
}

export async function writeAtomic(file: string, text: string): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`
  await writeFile(temporary, text, 'utf8')
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temporary, file)
      return
    } catch (error) {
      // On Windows, antivirus or indexers can hold the destination for a moment.
      const code = (error as NodeJS.ErrnoException).code
      if ((code !== 'EPERM' && code !== 'EBUSY') || attempt >= 5) {
        await rm(temporary, { force: true })
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)))
    }
  }
}

export class SettingsStore {
  private data: SettingsFile = structuredClone(EMPTY)
  private file: string
  private queue: Promise<void> = Promise.resolve()

  constructor(
    dir: string,
    private vault: Vault,
    private env: NodeJS.ProcessEnv = process.env
  ) {
    this.file = path.join(dir, 'settings.json')
  }

  async load(): Promise<void> {
    const text = await readFile(this.file, 'utf8').catch(() => null)
    if (!text) return
    const parsed = JSON.parse(text) as Partial<SettingsFile>
    this.data = { ...structuredClone(EMPTY), ...parsed, prefs: { ...EMPTY.prefs, ...parsed.prefs } }
  }

  private save(): Promise<void> {
    const snapshot = JSON.stringify(this.data, null, 2)
    this.queue = this.queue.catch(() => undefined).then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true })
      await writeAtomic(this.file, snapshot)
    })
    return this.queue
  }

  prefs(): Preferences {
    return this.data.prefs
  }

  speedOf(model: ModelRef): ModelSpeed | undefined {
    return this.data.speeds?.[modelKey(model)]
  }

  recordSpeed(model: ModelRef, firstTokenMs: number, generatingMs: number, outputTokens: number): void {
    if (outputTokens < MIN_OUTPUT_TO_MEASURE) return
    const tokensPerSecond = outputTokens / (Math.max(generatingMs, MIN_GENERATING_MS) / 1000)
    const previous = this.speedOf(model)
    const blend = (old: number | undefined, next: number): number => (old === undefined ? next : old + (next - old) * SPEED_SMOOTHING)
    this.data.speeds = {
      ...this.data.speeds,
      [modelKey(model)]: {
        tokensPerSecond: blend(previous?.tokensPerSecond, tokensPerSecond),
        firstTokenMs: blend(previous?.firstTokenMs, firstTokenMs)
      }
    }
    void this.save().catch(() => undefined)
  }

  async setPrefs(patch: Partial<Preferences>): Promise<Preferences> {
    this.data.prefs = { ...this.data.prefs, ...patch }
    await this.save()
    return this.data.prefs
  }

  private definition(id: string) {
    return PROVIDER_CATALOG.find((entry) => entry.id === id)
  }

  private async savedKey(id: string): Promise<string | null> {
    const stored = this.data.keys[id]
    if (!stored) return null
    try {
      return await this.vault.decrypt(stored)
    } catch {
      return null
    }
  }

  private async resolveKey(id: string): Promise<{ key: string | null; source: ProviderView['keySource'] }> {
    const saved = await this.savedKey(id)
    if (saved) return { key: saved, source: 'saved' }
    const definition = this.definition(id)
    // An environment key only ever goes to its vendor's own endpoint.
    const fromEnv = definition?.envKey && !this.data.baseUrls[id] ? this.env[definition.envKey] : undefined
    return fromEnv ? { key: fromEnv, source: 'env' } : { key: null, source: null }
  }

  async providers(): Promise<ProviderView[]> {
    const builtIn = await Promise.all(PROVIDER_CATALOG.map(async (definition): Promise<ProviderView> => ({
      id: definition.id,
      name: definition.name,
      protocol: definition.protocol,
      baseUrl: this.data.baseUrls[definition.id] ?? definition.baseUrl,
      defaultBaseUrl: definition.baseUrl,
      custom: false,
      local: definition.local === true,
      needsKey: definition.local !== true,
      keySource: (await this.resolveKey(definition.id)).source,
      envKey: definition.envKey,
      keyUrl: definition.keyUrl
    })))
    const custom = await Promise.all(this.data.custom.map(async (entry): Promise<ProviderView> => ({
      ...entry,
      defaultBaseUrl: entry.baseUrl,
      custom: true,
      local: false,
      needsKey: false,
      keySource: (await this.resolveKey(entry.id)).source
    })))
    return [...builtIn, ...custom]
  }

  async connection(id: string): Promise<ProviderConnection | null> {
    const definition = this.definition(id)
    const custom = this.data.custom.find((entry) => entry.id === id)
    if (!definition && !custom) return null
    const override = this.data.baseUrls[id]
    return {
      id,
      name: definition?.name ?? custom!.name,
      protocol: definition?.protocol ?? custom!.protocol,
      baseUrl: override ?? definition?.baseUrl ?? custom!.baseUrl,
      official: !!definition && !definition.local && !override,
      apiKey: (await this.resolveKey(id)).key,
      quirks: definition?.quirks
    }
  }

  async setKey(id: string, key: string | null): Promise<void> {
    if (!(await this.connection(id))) throw new Error('Provedor desconhecido.')
    if (key?.trim()) this.data.keys[id] = await this.vault.encrypt(key.trim())
    else delete this.data.keys[id]
    await this.save()
  }

  async setBaseUrl(id: string, baseUrl: string | null): Promise<void> {
    if (!(await this.connection(id))) throw new Error('Provedor desconhecido.')
    const trimmed = baseUrl?.trim().replace(/\/+$/, '')
    const definition = this.definition(id)
    if (trimmed) {
      if (!/^https?:\/\//.test(trimmed)) throw new Error('O endereço precisa começar com http:// ou https://')
      if (trimmed === definition?.baseUrl) delete this.data.baseUrls[id]
      else this.data.baseUrls[id] = trimmed
    } else {
      delete this.data.baseUrls[id]
    }
    await this.save()
  }

  async addCustom(input: { name: string; protocol: Protocol; baseUrl: string; key?: string }): Promise<void> {
    const baseUrl = input.baseUrl.trim().replace(/\/+$/, '')
    if (!input.name.trim()) throw new Error('Dê um nome ao provedor.')
    if (!/^https?:\/\//.test(baseUrl)) throw new Error('O endereço precisa começar com http:// ou https://')
    const id = `custom-${randomUUID().slice(0, 8)}`
    const encryptedKey = input.key?.trim() ? await this.vault.encrypt(input.key.trim()) : null
    this.data.custom.push({ id, name: input.name.trim(), protocol: input.protocol, baseUrl })
    if (encryptedKey) this.data.keys[id] = encryptedKey
    await this.save()
  }

  async removeCustom(id: string): Promise<void> {
    this.data.custom = this.data.custom.filter((entry) => entry.id !== id)
    delete this.data.keys[id]
    delete this.data.baseUrls[id]
    await this.save()
  }

  async mcpServers(): Promise<McpServerConfig[]> {
    if (!this.data.mcp) return []
    try {
      return JSON.parse(await this.vault.decrypt(this.data.mcp)) as McpServerConfig[]
    } catch {
      return []
    }
  }

  async setMcpServers(servers: McpServerConfig[]): Promise<void> {
    this.data.mcp = servers.length > 0 ? await this.vault.encrypt(JSON.stringify(servers)) : null
    await this.save()
  }
}

/**
 * What a deleted conversation leaves behind for Gastos: when each paid call happened, in which
 * project, with which model and how many tokens. No text, title, tool input or result survives.
 */
interface DeletedSpend {
  v: 1
  threadId: string
  workspace: string | null
  deletedAt: number
  tasks: { id: string; at: number }[]
  records: { at: number; model?: ModelRef; usage: Usage; taskId: string | null }[]
}

/** Every paid model call of one conversation (compaction summaries included), and the requests they answer. */
function spendOf(thread: Thread): SpendData {
  const records: SpendRecord[] = []
  const tasks: SpendTask[] = []
  const base = { threadId: thread.id, workspace: thread.workspace }
  let taskId: string | null = null
  for (const message of thread.messages) {
    // A failed check the app sent the model continues the task, it doesn't start one.
    if (message.role === 'user' && !isAppMessage(message)) {
      taskId = message.id
      const text = message.parts.flatMap((part) => (part.type === 'text' && !part.appContext ? [part.text] : [])).join(' ').replace(/\s+/g, ' ').trim()
      tasks.push({ id: message.id, threadId: thread.id, title: thread.title, text: text.slice(0, 160), at: message.createdAt })
    } else if (message.role === 'assistant' && message.usage) {
      records.push({ ...base, at: message.createdAt, model: message.model, usage: message.usage, taskId })
    }
  }
  for (const compaction of thread.compactions ?? []) {
    if (compaction.usage) records.push({ ...base, at: compaction.createdAt, model: compaction.model, usage: compaction.usage, taskId: null })
  }
  return { records, tasks }
}

/** Token counts and nothing else, whatever else an adapter may have put in `usage`. */
function usageNumbers(usage: Usage): Usage {
  const kept: Usage = { input: Number(usage.input) || 0, output: Number(usage.output) || 0 }
  for (const field of ['cached', 'cacheWrite', 'reasoning'] as const) {
    if (typeof usage[field] === 'number') kept[field] = usage[field]
  }
  return kept
}

export class ThreadStore {
  private dir: string
  /** Provider-specific replay data (`raw`), one file per message, named by content. */
  private rawDir: string
  /** The same raw object always has the same reference, so a save doesn't hash it again. */
  private rawRefs = new WeakMap<object, string>()
  /** Append-only, one deleted conversation per line. See DeletedSpend. */
  private ledger: string
  private summaries = new Map<string, ThreadSummary>()
  private cache = new Map<string, Thread>()
  private queues = new Map<string, Promise<void>>()
  /** A run that is still ending must not bring a deleted conversation back. */
  private removed = new Set<string>()

  constructor(dir: string) {
    this.dir = path.join(dir, 'threads')
    this.rawDir = path.join(dir, 'raw')
    this.ledger = path.join(dir, 'spending-deleted.jsonl')
  }

  /** Ids reach file paths, and they come from the renderer. */
  private fileFor(id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Identificador de conversa inválido.')
    return path.join(this.dir, `${id}.json`)
  }

  async load(): Promise<void> {
    await mkdir(this.dir, { recursive: true })
    for (const name of await readdir(this.dir)) {
      // Left by writeAtomic when the app was killed mid-write. Nothing writes yet at startup.
      if (/\.json\.[a-f0-9-]{36}\.tmp$/.test(name)) {
        await rm(path.join(this.dir, name), { force: true }).catch(() => undefined)
        continue
      }
      if (!name.endsWith('.json')) continue
      try {
        const thread = JSON.parse(await readFile(path.join(this.dir, name), 'utf8')) as Thread
        this.summaries.set(thread.id, summaryOf(thread))
      } catch {
        // A corrupt file costs that one conversation, not the whole app.
      }
    }
  }

  list(): ThreadSummary[] {
    return [...this.summaries.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async get(id: string): Promise<Thread | null> {
    const cached = this.cache.get(id)
    if (cached) return cached
    const text = await readFile(this.fileFor(id), 'utf8').catch(() => null)
    if (!text) return null
    const thread = JSON.parse(text) as Thread
    await this.restoreRaw(thread)
    this.cache.set(id, thread)
    return thread
  }

  private rawFile(ref: string): string {
    if (!/^[a-f0-9]{64}$/.test(ref)) throw new Error('Referência inválida.')
    return path.join(this.rawDir, `${ref}.json`)
  }

  /** Puts back what save() moved out. A missing file only costs the cache and signed reasoning of that message. */
  private async restoreRaw(thread: Thread): Promise<void> {
    await Promise.all(thread.messages.map(async (message) => {
      if (!message.rawRef) return
      const ref = message.rawRef
      delete message.rawRef
      try {
        message.raw = JSON.parse(await readFile(this.rawFile(ref), 'utf8')) as Message['raw']
        if (message.raw) this.rawRefs.set(message.raw, ref)
      } catch {
        // The conversation still replays from its canonical parts.
      }
    }))
  }

  /** The conversation as it goes to disk: raw replay data in files of its own, the rest inline. */
  private externalize(thread: Thread): { json: string; blobs: Map<string, string> } {
    const blobs = new Map<string, string>()
    const messages = thread.messages.map((message) => {
      if (!message.raw) return message
      let ref = this.rawRefs.get(message.raw)
      if (!ref) {
        const text = JSON.stringify(message.raw)
        ref = createHash('sha256').update(text).digest('hex')
        this.rawRefs.set(message.raw, ref)
        blobs.set(ref, text)
      }
      const { raw: _raw, ...rest } = message
      void _raw
      return { ...rest, rawRef: ref }
    })
    return { json: JSON.stringify({ ...thread, messages }), blobs }
  }

  private async writeBlobs(blobs: Map<string, string>): Promise<void> {
    if (blobs.size === 0) return
    await mkdir(this.rawDir, { recursive: true })
    for (const [ref, text] of blobs) {
      const file = this.rawFile(ref)
      if (await access(file).then(() => true, () => false)) continue
      await writeAtomic(file, text)
    }
  }
  /**
   * Every paid model call in every saved conversation, archived ones included, and in every
   * deleted one: what was paid stays in the totals after the conversation is gone.
   */
  async spendRecords(): Promise<SpendData> {
    const records: SpendRecord[] = []
    const tasks: SpendTask[] = []
    for (const id of this.summaries.keys()) {
      const thread = await this.get(id).catch(() => null)
      if (!thread) continue
      const spend = spendOf(thread)
      for (const record of spend.records) records.push(record)
      for (const task of spend.tasks) tasks.push(task)
    }
    for (const entry of await this.deletedSpend()) {
      // Never counted twice, should a deleted id ever be in use again.
      if (this.summaries.has(entry.threadId)) continue
      for (const task of entry.tasks) tasks.push({ id: task.id, threadId: entry.threadId, title: '', text: '', at: task.at, deleted: true })
      for (const record of entry.records) records.push({ threadId: entry.threadId, workspace: entry.workspace, ...record })
    }
    return { records, tasks }
  }

  private async deletedSpend(): Promise<DeletedSpend[]> {
    const text = await readFile(this.ledger, 'utf8').catch(() => '')
    const entries: DeletedSpend[] = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const entry = JSON.parse(line) as DeletedSpend
        if (typeof entry.threadId === 'string' && Array.isArray(entry.records) && Array.isArray(entry.tasks)) entries.push(entry)
      } catch {
        // A broken line costs the numbers of that one conversation.
      }
    }
    return entries
  }

  /** Writes down what the conversation cost, before it is deleted. Nothing to write when it cost nothing. */
  private async keepSpend(thread: Thread): Promise<void> {
    const { records, tasks } = spendOf(thread)
    if (records.length === 0) return
    const paid = new Set(records.map((record) => record.taskId))
    const entry: DeletedSpend = {
      v: 1,
      threadId: thread.id,
      workspace: thread.workspace,
      deletedAt: Date.now(),
      tasks: tasks.filter((task) => paid.has(task.id)).map(({ id, at }) => ({ id, at })),
      records: records.map(({ at, model, usage, taskId }) => ({
        at,
        ...(model ? { model: { provider: model.provider, id: model.id } } : {}),
        usage: usageNumbers(usage),
        taskId
      }))
    }
    await mkdir(path.dirname(this.ledger), { recursive: true })
    await appendFile(this.ledger, `${JSON.stringify(entry)}\n`, 'utf8')
  }

  async create(workspace: string | null, model: ModelRef | null): Promise<Thread> {
    const now = Date.now()
    const thread: Thread = {
      id: randomUUID(),
      title: NEW_THREAD_TITLE,
      createdAt: now,
      updatedAt: now,
      workspace,
      model,
      system: null,
      contextFiles: [],
      allowedTools: [],
      messages: []
    }
    this.cache.set(thread.id, thread)
    await this.save(thread)
    return thread
  }

  save(thread: Thread): Promise<void> {
    if (this.removed.has(thread.id)) return Promise.resolve()
    this.summaries.set(thread.id, summaryOf(thread))
    const { json: snapshot, blobs } = this.externalize(thread)
    const file = this.fileFor(thread.id)
    // Blobs first: a thread file never points at one that isn't on disk.
    const next = (this.queues.get(thread.id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      await this.writeBlobs(blobs)
      await writeAtomic(file, snapshot)
    })
    this.queues.set(thread.id, next)
    return next
  }

  async remove(id: string): Promise<void> {
    const file = this.fileFor(id)
    this.removed.add(id)
    await this.queues.get(id)?.catch(() => undefined)
    // An unreadable file has nothing to keep and is still deleted.
    const thread = await this.get(id).catch(() => null)
    try {
      if (thread) await this.keepSpend(thread)
    } catch (error) {
      // Without a record of what it cost, nothing is deleted: the person can try again.
      this.removed.delete(id)
      throw error
    }
    for (const message of thread?.messages ?? []) {
      const ref = message.raw ? this.rawRefs.get(message.raw) : undefined
      if (ref) await rm(this.rawFile(ref), { force: true }).catch(() => undefined)
    }
    this.summaries.delete(id)
    this.cache.delete(id)
    this.queues.delete(id)
    await rm(file, { force: true })
  }
}
