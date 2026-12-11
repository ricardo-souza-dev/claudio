import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isPreviewWidth } from '../shared/app-preview'

/** What the preview of one project had when the app was closed. */
export interface PreviewMemory {
  /** The panel was showing. */
  open: boolean
  /** The last page it showed, http or https. */
  url: string | null
  width: number | null
  /** Servers the person started from the panel and left running. They are offered again, never started. */
  commands: string[]
}

const FILE = 'preview-state.json'
const SAVE_DELAY_MS = 800
/** Projects remembered: the least recently changed go first. */
const MAX_PROJECTS = 20
const MAX_COMMANDS = 6
const MAX_COMMAND_CHARS = 500

const EMPTY: PreviewMemory = { open: false, url: null, width: null, commands: [] }

function clean(value: unknown): PreviewMemory | null {
  const saved = value as Partial<PreviewMemory> | null
  if (!saved || typeof saved !== 'object') return null
  return {
    open: saved.open === true,
    url: typeof saved.url === 'string' && /^https?:\/\//i.test(saved.url) ? saved.url : null,
    width: isPreviewWidth(saved.width) ? saved.width : null,
    commands: Array.isArray(saved.commands)
      ? saved.commands.filter((line): line is string => typeof line === 'string' && line.length > 0 && line.length <= MAX_COMMAND_CHARS).slice(0, MAX_COMMANDS)
      : []
  }
}

/**
 * Remembers each project's preview across restarts, in one small file. Nothing here runs anything:
 * the cost of a restart stays at reading this file once, and a write only when something changed.
 */
export class PreviewMemoryStore {
  private projects = new Map<string, PreviewMemory>()
  private timer: NodeJS.Timeout | undefined
  private dirty = false

  constructor(private dir: string) {
    try {
      const saved = JSON.parse(readFileSync(join(dir, FILE), 'utf8')) as Record<string, unknown>
      for (const [workspace, value] of Object.entries(saved)) {
        const memory = clean(value)
        if (memory) this.projects.set(workspace, memory)
      }
    } catch {
      // First run, or a file that is not readable: nothing to restore.
    }
  }

  get(workspace: string): PreviewMemory {
    const memory = this.projects.get(workspace)
    return memory ? { ...memory, commands: [...memory.commands] } : { ...EMPTY, commands: [] }
  }

  entries(): [string, PreviewMemory][] {
    return [...this.projects]
  }

  /** Changes only what differs, so a state event that repeats itself costs nothing. */
  update(workspace: string, patch: Partial<PreviewMemory>): void {
    const current = this.get(workspace)
    const next: PreviewMemory = { ...current, ...patch, commands: (patch.commands ?? current.commands).slice(-MAX_COMMANDS) }
    if (next.open === current.open && next.url === current.url && next.width === current.width && next.commands.join('\n') === current.commands.join('\n')) return
    this.projects.delete(workspace)
    this.projects.set(workspace, next)
    while (this.projects.size > MAX_PROJECTS) this.projects.delete(this.projects.keys().next().value as string)
    this.dirty = true
    this.timer ??= setTimeout(() => this.flush(), SAVE_DELAY_MS)
  }

  /** Commands the person left running: added when one starts, dropped when it ends. */
  track(workspace: string, command: string, running: boolean): void {
    const others = this.get(workspace).commands.filter((line) => line !== command)
    this.update(workspace, { commands: running ? [...others, command] : others })
  }

  /** Synchronous on purpose: it also runs as the app quits, and the file is a few hundred bytes. */
  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.dirty) return
    this.dirty = false
    try {
      writeFileSync(join(this.dir, FILE), JSON.stringify(Object.fromEntries(this.projects)), 'utf8')
    } catch {
      // The preview just opens as new next time.
    }
  }
}
