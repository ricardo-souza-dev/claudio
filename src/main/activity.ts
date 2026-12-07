import { appendFile, mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import type { ActivityEntry, ActivityInput } from '../shared/activity'
import type { Risk } from '../shared/types'

export type { ActivityEntry, ActivityInput, ToolDecision } from '../shared/activity'

const MAX_STRING = 300
const MAX_DEPTH = 4
const MAX_ITEMS = 20

/** Long text is cut, so the log never becomes a second copy of files that may hold secrets. */
export function summarizeInput(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > MAX_STRING ? `[${value.length} caracteres]` : value
  if (value === null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '[…]'
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((item) => summarizeInput(item, depth + 1))
    return value.length > MAX_ITEMS ? [...items, `[+${value.length - MAX_ITEMS} itens]`] : items
  }
  return Object.fromEntries(Object.entries(value).slice(0, MAX_ITEMS).map(([key, item]) => [key, summarizeInput(item, depth + 1)]))
}

/** For sensitive files not even the arguments are recorded, only which file. */
export function inputForLog(risk: Risk | undefined, input: Record<string, unknown> | undefined): unknown {
  if (!input) return undefined
  if (risk === 'sensitive') return typeof input.path === 'string' ? { path: input.path } : {}
  return summarizeInput(input)
}

/**
 * One append-only file per conversation. It records decisions (what ran, who allowed it, what
 * it cost), never the conversation itself, and it is never sent to a model.
 */
export class ActivityLog {
  private dir: string
  private queues = new Map<string, Promise<void>>()

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'activity')
  }

  /** Ids reach file paths, and they come from the renderer. */
  private fileFor(threadId: string): string {
    if (!/^[a-f0-9-]{36}$/.test(threadId)) throw new Error('Identificador de conversa inválido.')
    return path.join(this.dir, `${threadId}.jsonl`)
  }

  /** Never throws: losing a log line must not stop the agent. */
  record(threadId: string, entry: ActivityInput): Promise<void> {
    let file: string
    try {
      file = this.fileFor(threadId)
    } catch {
      return Promise.resolve()
    }
    const line = `${JSON.stringify({ v: 1, at: Date.now(), ...entry })}\n`
    const next = (this.queues.get(threadId) ?? Promise.resolve())
      .then(() => mkdir(this.dir, { recursive: true }))
      .then(() => appendFile(file, line, 'utf8'))
      .catch(() => undefined)
    this.queues.set(threadId, next)
    return next
  }

  async read(threadId: string): Promise<ActivityEntry[]> {
    await this.queues.get(threadId)
    const text = await readFile(this.fileFor(threadId), 'utf8').catch(() => '')
    const entries: ActivityEntry[] = []
    for (const line of text.split('\n')) {
      if (!line) continue
      try {
        entries.push(JSON.parse(line) as ActivityEntry)
      } catch {
        // A line cut by a crash costs only itself.
      }
    }
    return entries
  }

  async remove(threadId: string): Promise<void> {
    await this.queues.get(threadId)
    this.queues.delete(threadId)
    await rm(this.fileFor(threadId), { force: true })
  }
}
