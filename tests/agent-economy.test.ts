import { describe, expect, it } from 'vitest'
import { closestLineHint, stripNativeErrorNoise } from '../src/main/tools/builtin'
import { lastBatchSucceeded, withoutRepeatedRead } from '../src/main/agent/runner'
import type { Thread } from '../src/shared/types'

const NOISE = [
  'node.exe : npm notice run letztech-api@0.0.1 npx',
  'No linha:1 caractere:1',
  '+ & "C:\\Program Files\\nodejs/node.exe" "C:\\Users\\x\\npx-cli.js" jest',
  '+ ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~',
  '    + CategoryInfo          : NotSpecified: (npm notice run ...:String) [], RemoteException',
  '    + FullyQualifiedErrorId : NativeCommandError',
  ' ',
  'PASS src/a.spec.ts'
].join('\r\n')

describe('stripNativeErrorNoise', () => {
  it('drops the PowerShell error-record header and keeps the real text', () => {
    const cleaned = stripNativeErrorNoise(NOISE)
    expect(cleaned).not.toContain('NativeCommandError')
    expect(cleaned).not.toContain('CategoryInfo')
    expect(cleaned).toContain('npm notice run letztech-api@0.0.1 npx')
    expect(cleaned).toContain('PASS src/a.spec.ts')
    expect(cleaned).not.toContain('node.exe :')
  })

  it('leaves other output alone', () => {
    expect(stripNativeErrorNoise('No linha:2 caractere:3\nerro de sintaxe')).toBe('No linha:2 caractere:3\nerro de sintaxe')
    expect(stripNativeErrorNoise('ok')).toBe('ok')
  })
})

describe('closestLineHint', () => {
  const file = 'function a() {\n    return 1\n}\n'
  it('points at the line that differs only by indentation', () => {
    expect(closestLineHint(file, 'return 1\nreturn 2')).toContain('linha 2')
  })
  it('says when no line matches', () => {
    expect(closestLineHint(file, 'nothing like this')).toContain('read_file')
  })
})

describe('lastBatchSucceeded', () => {
  const thread = (parts: unknown[]): Thread => ({ messages: [{ role: 'tool', parts }] }) as unknown as Thread
  it('is true only for a tool batch without errors', () => {
    expect(lastBatchSucceeded(thread([{ type: 'tool_result', isError: false }]))).toBe(true)
    expect(lastBatchSucceeded(thread([{ type: 'tool_result' }, { type: 'tool_result', isError: true }]))).toBe(false)
    expect(lastBatchSucceeded({ messages: [{ role: 'assistant', parts: [] }] } as unknown as Thread)).toBe(false)
  })
})

describe('withoutRepeatedRead', () => {
  const body = 'linha de código\n'.repeat(200)
  const call = (id: string, path = 'a.ts') => ({ type: 'tool_call', id, name: 'read_file', input: { path } })
  const result = (id: string, content: string) => ({ type: 'tool_result', callId: id, name: 'read_file', content })
  const history = (content: string): Thread => ({
    messages: [
      { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'oi' }], createdAt: 1 },
      { id: 'm2', role: 'assistant', parts: [call('c1')], createdAt: 2 },
      { id: 'm3', role: 'tool', parts: [result('c1', content)], createdAt: 3 }
    ]
  }) as unknown as Thread

  it('replaces an identical second read with a note', () => {
    const out = withoutRepeatedRead(history(body), call('c2') as never, result('c2', body) as never)
    expect(out.content).toContain('identical')
    expect(out.content.length).toBeLessThan(300)
  })

  it('keeps the content when the file changed, the path differs, or it is short', () => {
    expect(withoutRepeatedRead(history(body), call('c2') as never, result('c2', body + 'x') as never).content).toBe(body + 'x')
    expect(withoutRepeatedRead(history(body), call('c2', 'b.ts') as never, result('c2', body) as never).content).toBe(body)
    expect(withoutRepeatedRead(history('curto'), call('c2') as never, result('c2', 'curto') as never).content).toBe('curto')
  })
})

describe('ThreadStore raw replay data', () => {
  it('moves raw out of the thread file and puts it back on load', async () => {
    const { mkdtemp, readFile, readdir, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const path = await import('node:path')
    const { ThreadStore } = await import('../src/main/store')
    const root = await mkdtemp(path.join(tmpdir(), 'claudio-raw-'))
    try {
      const store = new ThreadStore(root)
      await store.load()
      const thread = await store.create(null, null)
      const raw = { provider: 'openai', model: 'm', data: [{ encrypted_content: 'x'.repeat(5000) }] }
      thread.messages.push({ id: 'm_1', role: 'assistant', parts: [{ type: 'text', text: 'oi' }], createdAt: 1, raw } as never)
      await store.save(thread)
      const onDisk = await readFile(path.join(root, 'threads', `${thread.id}.json`), 'utf8')
      expect(onDisk.length).toBeLessThan(1500)
      expect(onDisk).toContain('rawRef')
      expect(await readdir(path.join(root, 'raw'))).toHaveLength(1)

      const reopened = new ThreadStore(root)
      await reopened.load()
      const loaded = await reopened.get(thread.id)
      expect(loaded!.messages[0].raw).toEqual(raw)
      expect(loaded!.messages[0].rawRef).toBeUndefined()

      await reopened.remove(thread.id)
      expect(await readdir(path.join(root, 'raw'))).toHaveLength(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
