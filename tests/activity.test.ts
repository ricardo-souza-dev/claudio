import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ApprovalDecision, ModelInfo, ModelRef, PermissionMode, Thread } from '../src/shared/types'
import { ActivityLog, inputForLog, summarizeInput, type ActivityEntry } from '../src/main/activity'
import { Runner } from '../src/main/agent/runner'
import { createAdapter } from '../src/main/providers/catalog'
import { workspaceTools } from '../src/main/tools/builtin'
import { startMockLlm, type MockLlm } from './fixtures/mock-llm'

const ID = '00000000-0000-4000-8000-000000000002'
const COMPAT: ModelRef = { provider: 'compat', id: 'chat-mock' }

describe('summarizeInput e inputForLog', () => {
  it('cuts long text so file contents never land in the log', () => {
    const out = summarizeInput({ path: 'a.txt', content: 'x'.repeat(5000) }) as Record<string, string>
    expect(out.path).toBe('a.txt')
    expect(out.content).toBe('[5000 caracteres]')
  })

  it('keeps only the path for sensitive files, even when the text is short', () => {
    expect(inputForLog('sensitive', { path: '.env', content: 'SEGREDO=1' })).toEqual({ path: '.env' })
    expect(inputForLog('sensitive', { content: 'SEGREDO=1' })).toEqual({})
  })

  it('bounds depth and list size', () => {
    const list = summarizeInput(Array.from({ length: 50 }, (_, i) => i)) as unknown[]
    expect(list).toHaveLength(21)
    expect(JSON.stringify(summarizeInput({ a: { b: { c: { d: { e: 'fundo' } } } } }))).toContain('[…]')
  })
})

describe('ActivityLog', () => {
  let dir: string
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'uni-activity-')) })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('appends in order, one JSON line each, with version and time', async () => {
    const log = new ActivityLog(dir)
    void log.record(ID, { type: 'run', phase: 'end', outcome: 'completed', durationMs: 1 })
    void log.record(ID, { type: 'run', phase: 'end', outcome: 'aborted', durationMs: 2 })
    const entries = await log.read(ID)
    expect(entries.map((entry) => entry.type === 'run' && entry.phase === 'end' && entry.outcome)).toEqual(['completed', 'aborted'])
    expect(entries[0]).toMatchObject({ v: 1 })
    expect(typeof entries[0].at).toBe('number')
  })

  it('skips a line cut by a crash and keeps the rest', async () => {
    const log = new ActivityLog(dir)
    await log.record(ID, { type: 'run', phase: 'end', outcome: 'completed', durationMs: 1 })
    const file = path.join(dir, 'activity', `${ID}.jsonl`)
    await writeFile(file, `${await readFile(file, 'utf8')}{"v":1,"at":`, 'utf8')
    expect(await log.read(ID)).toHaveLength(1)
  })

  it('ignores invalid ids instead of touching paths, and removes with the conversation', async () => {
    const log = new ActivityLog(dir)
    await expect(log.record('../../x', { type: 'run', phase: 'end', outcome: 'completed', durationMs: 1 })).resolves.toBeUndefined()
    await log.record(ID, { type: 'run', phase: 'end', outcome: 'completed', durationMs: 1 })
    await log.remove(ID)
    expect(await log.read(ID)).toEqual([])
  })
})

describe('o agente registra o que decidiu', () => {
  let llm: MockLlm
  let workspace: string
  let log: ActivityEntry[]

  beforeAll(async () => { llm = await startMockLlm() })
  afterAll(() => llm.close())
  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'uni-activity-run-'))
    log = []
  })
  afterEach(() => rm(workspace, { recursive: true, force: true }))

  function run(decision: ApprovalDecision, text: string, mode: PermissionMode = 'ask') {
    const info: ModelInfo = { ...COMPAT, label: 'chat-mock', providerName: 'Compat' }
    const runner = new Runner({
      resolveModel: async () => ({
        adapter: createAdapter({ id: 'compat', official: false, apiKey: 'k', protocol: 'openai-chat', baseUrl: `${llm.url}/compat/v1`, name: 'Compat' }),
        info
      }),
      toolsFor: () => workspaceTools(workspace),
      memory: () => '',
      emit: () => undefined,
      save: async () => undefined,
      requestApproval: async () => decision,
      activity: (_id, entry) => { log.push({ v: 1, at: Date.now(), ...entry } as ActivityEntry) }
    })
    const now = Date.now()
    const thread: Thread = { id: ID, title: 'x', createdAt: now, updatedAt: now, workspace, model: null, system: null, contextFiles: [], allowedTools: [], messages: [] }
    return runner.send(thread, { threadId: ID, text, model: COMPAT, permissionMode: mode })
  }

  const tools = () => log.flatMap((entry) => (entry.type === 'tool' ? [entry] : []))

  it('records an approved write with the path but not the content', async () => {
    await run('allow', `ferramenta: write_file {"path":"novo.txt","content":"${'z'.repeat(400)}"}`)
    expect(log[0]).toMatchObject({ type: 'run', phase: 'start', mode: 'ask' })
    expect(tools()).toHaveLength(1)
    expect(tools()[0]).toMatchObject({ tool: 'write_file', risk: 'write', decision: 'approved', isError: false })
    expect(JSON.stringify(tools()[0].input)).toContain('novo.txt')
    expect(JSON.stringify(tools()[0].input)).not.toContain('zzzz')
    expect(log.some((entry) => entry.type === 'turn')).toBe(true)
    expect(log.at(-1)).toMatchObject({ type: 'run', phase: 'end', outcome: 'completed' })
  })

  it('records a denied action as denied, and "always" as approved-always', async () => {
    await run('deny', 'ferramenta: write_file {"path":"a.txt","content":"1"}')
    expect(tools()[0]).toMatchObject({ decision: 'denied', isError: true })
    log = []
    await run('allow-always', 'ferramenta: write_file {"path":"b.txt","content":"1"}')
    expect(tools()[0]).toMatchObject({ decision: 'approved-always' })
  })

  it('records auto-allowed reads as auto, blocks as blocked, and bad arguments as invalid', async () => {
    await writeFile(path.join(workspace, 'l.txt'), 'oi')
    await run('allow', 'ferramenta: read_file {"path":"l.txt"}')
    expect(tools()[0]).toMatchObject({ tool: 'read_file', risk: 'read', decision: 'auto' })
    log = []
    await run('allow', 'ferramenta: write_file {"path":"x.txt","content":"1"}', 'read-only')
    expect(tools()[0]).toMatchObject({ decision: 'blocked', isError: true })
    log = []
    await run('allow', 'ferramenta: write_file {"path":"x.txt"}')
    expect(tools()[0]).toMatchObject({ decision: 'invalid', isError: true })
  })

  it('records the files a write changed, with hashes and no content', async () => {
    await writeFile(path.join(workspace, 'a.txt'), 'antes')
    await run('allow', 'ferramenta: write_file {"path":"a.txt","content":"depois"}')
    const change = log.find((entry) => entry.type === 'change')
    expect(change).toMatchObject({ tool: 'write_file', path: 'a.txt', restorable: false })
    expect(change).toMatchObject({ before: expect.stringMatching(/^[a-f0-9]{64}$/), after: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(JSON.stringify(change)).not.toContain('depois')
  })

  it('never records what was inside a sensitive file write', async () => {
    await run('allow', 'ferramenta: write_file {"path":".env","content":"SEGREDO=1"}', 'auto')
    expect(tools()[0]).toMatchObject({ risk: 'sensitive', decision: 'approved', input: { path: '.env' } })
    expect(JSON.stringify(log)).not.toContain('SEGREDO')
  })
})
