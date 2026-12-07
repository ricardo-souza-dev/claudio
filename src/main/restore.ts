import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ActivityEntry, ActivityInput } from './activity'
import { resolveInside } from './tools/builtin'
import type { ChangeRecord, RevertResult } from '../shared/types'

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/**
 * What a file held before the agent changed it, named by content like attachments are, so the
 * same bytes are stored once. Only "before" is kept: "after" is just a hash, used to notice
 * that the person changed the file again.
 */
export class RestoreStore {
  private dir: string

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'restore')
  }

  private fileFor(hash: string): string {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Referência de restauração inválida.')
    return path.join(this.dir, hash)
  }

  async put(bytes: Buffer): Promise<string> {
    const hash = sha256(bytes)
    await mkdir(this.dir, { recursive: true })
    await writeFile(this.fileFor(hash), bytes)
    return hash
  }

  async get(hash: string): Promise<Buffer | null> {
    return readFile(this.fileFor(hash)).catch(() => null)
  }
}


/** The changes the agent made, oldest first, each marked when a revert already undid it. */
export function changesFrom(entries: ActivityEntry[]): ChangeRecord[] {
  const done = new Set(entries.flatMap((entry) => (entry.type === 'revert' && (entry.status === 'restored' || entry.status === 'removed') ? [`${entry.callId}\0${entry.path}`] : [])))
  return entries.flatMap((entry) =>
    entry.type === 'change'
      ? [{ callId: entry.callId, tool: entry.tool, at: entry.at, path: entry.path, before: entry.before, after: entry.after, restorable: entry.restorable, reverted: done.has(`${entry.callId}\0${entry.path}`) }]
      : []
  )
}

/**
 * Puts files back as they were, newest change first (`changes` come oldest first). A file is only touched if it still holds
 * what the agent wrote: if the person edited it since, the change is reported and left alone.
 */
export async function revertChanges(
  root: string,
  store: RestoreStore,
  changes: ChangeRecord[],
  record: (entry: ActivityInput) => void
): Promise<RevertResult[]> {
  const results: RevertResult[] = []
  // The log is in the order things happened (timestamps can tie), so undoing is simply the reverse.
  for (const change of [...changes].reverse()) {
    const result = await revertOne(root, store, change)
    if (result.status !== 'already') record({ type: 'revert', callId: change.callId, path: change.path, status: result.status })
    results.push(result)
  }
  return results
}

async function revertOne(root: string, store: RestoreStore, change: ChangeRecord): Promise<RevertResult> {
  const base = { callId: change.callId, path: change.path }
  if (change.reverted) return { ...base, status: 'already' }
  if (!change.restorable) return { ...base, status: 'unrestorable', message: 'O conteúdo anterior não foi guardado.' }
  try {
    const file = await resolveInside(root, change.path)
    const current = await readFile(file).catch(() => null)
    const currentHash = current ? sha256(current) : null
    if (currentHash !== change.after) return { ...base, status: 'changed-since', message: 'O arquivo mudou depois da alteração do agente.' }
    if (change.before === null) {
      await rm(file, { force: true })
      return { ...base, status: 'removed' }
    }
    const previous = await store.get(change.before)
    if (!previous) return { ...base, status: 'no-backup', message: 'O conteúdo anterior não está mais guardado.' }
    await writeFile(file, previous)
    return { ...base, status: 'restored' }
  } catch (error) {
    return { ...base, status: 'error', message: (error as Error).message }
  }
}
