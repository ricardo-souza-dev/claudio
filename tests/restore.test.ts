import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ActivityEntry, ActivityInput } from '../src/main/activity'
import { changesFrom, revertChanges, RestoreStore, sha256 } from '../src/main/restore'
import { workspaceTools } from '../src/main/tools/builtin'
import type { FileChange } from '../src/main/tools/types'

let root: string
let data: string
let store: RestoreStore
let log: ActivityEntry[]

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uni-restore-ws-'))
  data = await mkdtemp(path.join(tmpdir(), 'uni-restore-data-'))
  store = new RestoreStore(data)
  log = []
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(data, { recursive: true, force: true })
})

const tool = (name: string) => workspaceTools(root, store).find((candidate) => candidate.name === name)!
const signal = new AbortController().signal
const read = (file: string) => readFile(path.join(root, file), 'utf8')
const exists = (file: string) => stat(path.join(root, file)).then(() => true, () => false)

/** Runs a tool and logs its changes the way the runner does. */
let call = 0
async function act(name: string, input: Record<string, unknown>): Promise<FileChange[]> {
  const result = await tool(name).run(input, signal)
  const id = `c${++call}`
  for (const change of result.changes ?? []) log.push({ v: 1, at: Date.now(), type: 'change', id: `${id}-${change.path}`, callId: 'call_repetido', tool: name, ...change })
  return result.changes ?? []
}
const record = (entry: ActivityInput): void => { log.push({ v: 1, at: Date.now(), ...entry } as ActivityEntry) }
const undo = (ids?: string[]) => revertChanges(root, store, changesFrom(log).filter((change) => !ids || ids.includes(change.id)), record)

describe('pontos de restauração', () => {
  it('puts an overwritten file back exactly as it was', async () => {
    await writeFile(path.join(root, 'a.txt'), 'original\n')
    await act('write_file', { path: 'a.txt', content: 'novo' })
    expect(await read('a.txt')).toBe('novo')
    expect((await undo()).map((r) => r.status)).toEqual(['restored'])
    expect(await read('a.txt')).toBe('original\n')
  })

  it('removes a file the agent created', async () => {
    await act('write_file', { path: 'pasta/novo.txt', content: 'x' })
    expect((await undo())[0].status).toBe('removed')
    expect(await exists('pasta/novo.txt')).toBe(false)
  })

  it('undoes a chain of edits to the same file back to the start', async () => {
    await writeFile(path.join(root, 'f.txt'), 'um dois três')
    await act('edit_file', { path: 'f.txt', old_string: 'dois', new_string: '2' })
    await act('write_file', { path: 'f.txt', content: 'reescrito' })
    await act('edit_file', { path: 'f.txt', old_string: 'reescrito', new_string: 'final' })
    expect((await undo()).map((r) => r.status)).toEqual(['restored', 'restored', 'restored'])
    expect(await read('f.txt')).toBe('um dois três')
  })

  it('leaves a file alone when the person changed it after the agent', async () => {
    await writeFile(path.join(root, 'a.txt'), 'original')
    await act('write_file', { path: 'a.txt', content: 'do agente' })
    await writeFile(path.join(root, 'a.txt'), 'do agente + minha edição')
    const [result] = await undo()
    expect(result.status).toBe('changed-since')
    expect(await read('a.txt')).toBe('do agente + minha edição')
  })

  it('does not undo the same change twice, and can undo a single call', async () => {
    await writeFile(path.join(root, 'a.txt'), 'A')
    await writeFile(path.join(root, 'b.txt'), 'B')
    await act('write_file', { path: 'a.txt', content: 'A2' })
    await act('write_file', { path: 'b.txt', content: 'B2' })
    await undo([`c${call}-b.txt`]) // only the last one, though every call shares one tool call id
    expect(await read('a.txt')).toBe('A2')
    expect(await read('b.txt')).toBe('B')
    const second = await undo()
    expect(second.map((r) => `${r.path}:${r.status}`).sort()).toEqual(['a.txt:restored', 'b.txt:already'])
    expect(await read('a.txt')).toBe('A')
    expect(changesFrom(log).every((change) => change.reverted)).toBe(true)
  })

  it('keeps no copy of sensitive files, and says they cannot be undone', async () => {
    await writeFile(path.join(root, '.env'), 'SEGREDO=1')
    const [change] = await act('write_file', { path: '.env', content: 'SEGREDO=2' })
    expect(change.restorable).toBe(false)
    expect(await store.get(sha256(Buffer.from('SEGREDO=1')))).toBeNull()
    expect((await undo())[0].status).toBe('unrestorable')
    expect(await read('.env')).toBe('SEGREDO=2')
  })

  it('reports a missing backup instead of failing', async () => {
    await writeFile(path.join(root, 'a.txt'), 'A')
    const [change] = await act('write_file', { path: 'a.txt', content: 'A2' })
    await rm(path.join(data, 'restore', change.before!))
    expect((await undo())[0].status).toBe('no-backup')
    expect(await read('a.txt')).toBe('A2')
  })

  it('refuses paths that escape the folder', async () => {
    log.push({ v: 1, at: 1, type: 'change', id: 'x', callId: 'x', tool: 'write_file', path: '../fora.txt', before: null, after: sha256(Buffer.from('')), restorable: true })
    expect((await undo())[0].status).toBe('error')
  })

  it('records every revert in the activity log', async () => {
    await mkdir(path.join(root, 'd'))
    await act('write_file', { path: 'd/a.txt', content: 'x' })
    await undo()
    expect(log.at(-1)).toMatchObject({ type: 'revert', path: 'd/a.txt', status: 'removed' })
  })
})
