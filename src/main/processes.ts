import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { detectLocalUrl, type ProcessInfo } from '../shared/processes'
import type { UniEvent } from '../shared/types'
import { terminalEnvironment } from './environment'
import { killTree, powershellScript } from './tools/builtin'

const MAX_RUNNING = 16
const MAX_RUNNING_PER_PROJECT = 6
/** Ended processes kept on the list per project, so their output can still be read. */
const MAX_ENDED_PER_PROJECT = 10
const BUFFER_LIMIT = 200_000
const FLUSH_MS = 100
const FLUSH_SIZE = 32_768
/** How much of the latest output is searched for the server's address. */
const SCAN_LIMIT = 8000
const MAX_COMMAND_CHARS = 4000
const STOP_WAIT_MS = 5000

/** A kill that hangs must not hold up the list. */
function withinStopWait(kill: Promise<void>): Promise<void> {
  return Promise.race([kill, new Promise<void>((resolve) => setTimeout(resolve, STOP_WAIT_MS).unref())])
}

interface Entry {
  info: ProcessInfo
  child: ChildProcess | null
  output: string
  pending: string
  scan: string
  timer?: ReturnType<typeof setTimeout>
  stopping: boolean
  /** Called when the address appears or the process ends. */
  waiters: Set<() => void>
}

/**
 * Long-running commands of a project, like `npm run dev`: they outlive a tool call, so `run_command`
 * (which waits for the end) can't hold them. Output is kept for the panel and the agent, and the
 * first local address printed is what the preview opens. They belong to the project, not to a
 * conversation, and end when stopped or when the app quits.
 */
export class ProcessService {
  private entries = new Map<string, Entry>()
  private disposed = false

  constructor(private emit: (event: UniEvent) => void) {}

  list(workspace?: string): ProcessInfo[] {
    return [...this.entries.values()].filter((entry) => workspace === undefined || entry.info.workspace === workspace).map((entry) => ({ ...entry.info }))
  }

  /** The one running this exact command in the project, if any. */
  running(workspace: string, command: string): ProcessInfo | undefined {
    const wanted = command.trim()
    return this.list(workspace).find((info) => info.status === 'running' && info.command === wanted)
  }

  async start(workspace: string, command: string, origin: ProcessInfo['origin']): Promise<ProcessInfo> {
    if (this.disposed) throw new Error('Os processos estão sendo encerrados.')
    const line = typeof command === 'string' ? command.trim() : ''
    if (!line) throw new Error('Digite o comando a executar.')
    if (line.length > MAX_COMMAND_CHARS || /[\u0000]/.test(line)) throw new Error('Comando inválido ou longo demais.')
    if (this.running(workspace, line)) throw new Error('Este comando já está rodando neste projeto.')
    const active = this.list().filter((info) => info.status === 'running')
    if (active.length >= MAX_RUNNING) throw new Error(`Limite de ${MAX_RUNNING} processos rodando. Pare um para iniciar outro.`)
    if (active.filter((info) => info.workspace === workspace).length >= MAX_RUNNING_PER_PROJECT) {
      throw new Error(`Limite de ${MAX_RUNNING_PER_PROJECT} processos rodando neste projeto. Pare um para iniciar outro.`)
    }
    const cwd = await realpath(workspace).catch(() => null)
    if (!cwd || !(await stat(cwd)).isDirectory()) throw new Error('A pasta do projeto não existe.')
    this.prune(workspace)

    const info: ProcessInfo = { id: `p_${randomUUID().slice(0, 8)}`, workspace, command: line, status: 'running', startedAt: Date.now(), origin }
    const entry: Entry = { info, child: null, output: '', pending: '', scan: '', stopping: false, waiters: new Set() }
    this.entries.set(info.id, entry)

    // A server should open in the preview, not in the system browser (Create React App and others read BROWSER).
    const env = { ...terminalEnvironment(), BROWSER: 'none' }
    const windows = process.platform === 'win32'
    // stdin stays open and silent: some watchers (esbuild's, for one) stop when it closes.
    const child = windows
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', powershellScript(line)], { cwd, windowsHide: true, env, stdio: 'pipe' })
      : spawn(process.env.SHELL || '/bin/bash', ['-c', line], { cwd, detached: true, env, stdio: 'pipe' })
    entry.child = child
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    const collect = (text: string): void => this.collect(entry, text)
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    child.stdin?.on('error', () => undefined)
    child.on('error', (error) => {
      this.collect(entry, `Não foi possível executar: ${error.message}\n`)
      this.finish(entry, null)
    })
    child.on('close', (code) => this.finish(entry, code))
    this.emit({ type: 'process-changed', process: { ...info } })
    return { ...info }
  }

  private collect(entry: Entry, text: string): void {
    if (!this.entries.has(entry.info.id)) return
    entry.pending += text
    if (!entry.info.url) {
      entry.scan = (entry.scan + text).slice(-SCAN_LIMIT)
      const url = detectLocalUrl(entry.scan)
      if (url) {
        entry.info.url = url
        this.flush(entry)
        this.emit({ type: 'process-changed', process: { ...entry.info } })
        this.wake(entry)
      }
    }
    if (entry.pending.length >= FLUSH_SIZE) this.flush(entry)
    else entry.timer ??= setTimeout(() => this.flush(entry), FLUSH_MS)
  }

  private flush(entry: Entry): void {
    clearTimeout(entry.timer)
    entry.timer = undefined
    if (!entry.pending) return
    const text = entry.pending
    entry.pending = ''
    entry.output = (entry.output + text).slice(-BUFFER_LIMIT)
    this.emit({ type: 'process-output', id: entry.info.id, text })
  }

  private finish(entry: Entry, code: number | null): void {
    if (entry.info.status !== 'running') return
    this.flush(entry)
    entry.info.status = entry.stopping ? 'stopped' : 'exited'
    entry.info.exitCode = entry.stopping ? null : code
    entry.info.endedAt = Date.now()
    entry.child = null
    if (this.entries.has(entry.info.id)) this.emit({ type: 'process-changed', process: { ...entry.info } })
    this.wake(entry)
  }

  private wake(entry: Entry): void {
    for (const waiter of [...entry.waiters]) waiter()
  }

  private get(id: string): Entry {
    const entry = this.entries.get(id)
    if (!entry) throw new Error('Processo não encontrado.')
    return entry
  }

  info(id: string): ProcessInfo {
    return { ...this.get(id).info }
  }

  read(id: string): { process: ProcessInfo; output: string } {
    const entry = this.get(id)
    this.flush(entry)
    return { process: { ...entry.info }, output: entry.output }
  }

  /** Resolves once the address appears, the process ends, the time runs out or the signal aborts. */
  waitForUrl(id: string, timeoutMs: number, signal?: AbortSignal): Promise<ProcessInfo> {
    const entry = this.get(id)
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = (): void => {
        clearTimeout(timer)
        entry.waiters.delete(done)
        signal?.removeEventListener('abort', done)
        this.flush(entry)
        resolve({ ...entry.info })
      }
      if (entry.info.url || entry.info.status !== 'running' || signal?.aborted) return done()
      entry.waiters.add(done)
      timer = setTimeout(done, timeoutMs)
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  async stop(id: string): Promise<ProcessInfo> {
    const entry = this.get(id)
    if (entry.info.status !== 'running') return { ...entry.info }
    entry.stopping = true
    const ended = new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        entry.waiters.delete(waiter)
        resolve()
      }
      const waiter = (): void => {
        if (entry.info.status !== 'running') done()
      }
      const timer = setTimeout(done, STOP_WAIT_MS)
      entry.waiters.add(waiter)
    })
    // On Windows the shell can end before the server it started: wait for the whole tree.
    await Promise.all([ended, withinStopWait(killTree(entry.child?.pid))])
    // A process that ignored the kill is still given up on: the list must not lie about it.
    if (entry.info.status === 'running') this.finish(entry, null)
    return { ...entry.info }
  }

  /** Stops it and starts the same command again, in its place on the list. */
  async restart(id: string): Promise<ProcessInfo> {
    const { info } = this.get(id)
    await this.stop(id)
    this.remove(id)
    return this.start(info.workspace, info.command, info.origin)
  }

  /** Takes an ended process off the list. */
  remove(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    if (entry.info.status === 'running') throw new Error('Pare o processo antes de tirá-lo da lista.')
    clearTimeout(entry.timer)
    this.entries.delete(id)
    this.emit({ type: 'process-removed', id })
  }

  /** Keeps the list short: the oldest ended processes of the project go first. */
  private prune(workspace: string): void {
    const ended = this.list(workspace).filter((info) => info.status !== 'running').sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
    for (const info of ended.slice(0, Math.max(0, ended.length - (MAX_ENDED_PER_PROJECT - 1)))) this.remove(info.id)
  }

  /** Stops everything; resolves once the processes are gone, which closing the app does not wait for. */
  dispose(): Promise<void> {
    this.disposed = true
    const kills: Promise<void>[] = []
    for (const entry of this.entries.values()) {
      if (entry.info.status !== 'running') continue
      entry.stopping = true
      kills.push(withinStopWait(killTree(entry.child?.pid)))
    }
    return Promise.all(kills).then(() => undefined)
  }
}
