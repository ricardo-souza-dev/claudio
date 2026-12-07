import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Compaction, Message, ModelInfo, ModelRef, Thread, UniEvent } from '../src/shared/types'
import { chooseCut } from '../src/shared/compaction'
import { summarizeUsage } from '../src/shared/usage'
import { compactionRequestText, fitText, summaryNote, transcriptOf, viewOf } from '../src/main/agent/compaction'
import { Runner } from '../src/main/agent/runner'
import { createAdapter } from '../src/main/providers/catalog'
import { contextOf } from '../src/main/providers/history'
import { workspaceTools } from '../src/main/tools/builtin'
import { startMockLlm, type MockLlm } from './fixtures/mock-llm'

const user = (id: string, text: string): Message => ({ id, role: 'user', parts: [{ type: 'text', text }], createdAt: 1 })
const assistant = (id: string, text: string, extra: Partial<Message> = {}): Message => ({ id, role: 'assistant', parts: [{ type: 'text', text }], createdAt: 1, ...extra })
const call = (id: string, callId: string): Message => ({ id, role: 'assistant', parts: [{ type: 'tool_call', id: callId, name: 'read_file', input: { path: 'a' } }], createdAt: 1 })
const result = (id: string, callId: string): Message => ({ id, role: 'tool', parts: [{ type: 'tool_result', callId, name: 'read_file', content: 'conteúdo do arquivo' }], createdAt: 1 })

function thread(messages: Message[], compactions?: Compaction[]): Thread {
  return { id: '00000000-0000-4000-8000-000000000003', title: 'x', createdAt: 1, updatedAt: 1, workspace: '/tmp', model: null, system: 'SISTEMA', contextFiles: [], allowedTools: [], messages, ...(compactions ? { compactions } : {}) }
}

const compaction = (upTo: number, summary = 'RESUMO'): Compaction => ({ upTo, summary, createdAt: 5, messageCount: 99, model: { provider: 'x', id: 'y' }, contextAfter: 123 })

describe('onde cortar', () => {
  it('cuts at the last user message, so the last exchange stays whole', () => {
    const messages = [user('u1', 'a'), assistant('a1', 'b'), user('u2', 'c'), call('c1', 't1'), result('r1', 't1'), assistant('a2', 'd')]
    expect(chooseCut(thread(messages))).toEqual({ upTo: 2 })
  })

  it('never cuts between a tool call and its result', () => {
    const messages = [user('u1', 'a'), call('c1', 't1'), result('r1', 't1'), assistant('a1', 'ok'), user('u2', 'b'), call('c2', 't2'), result('r2', 't2')]
    const cut = chooseCut(thread(messages)) as { upTo: number }
    expect(messages[cut.upTo].role).toBe('user')
  })

  it('has nothing to summarize with one round, or when only the last round is left', () => {
    expect('reason' in chooseCut(thread([user('u1', 'a'), assistant('a1', 'b')]))).toBe(true)
    const messages = [user('u1', 'a'), assistant('a1', 'b'), user('u2', 'c'), assistant('a2', 'd')]
    expect('reason' in chooseCut(thread(messages, [compaction(2)]))).toBe(true)
  })

  it('ignores refused user turns marked as excluded', () => {
    const messages = [user('u1', 'a'), assistant('a1', 'b'), { ...user('u2', 'c'), excluded: true }]
    expect('reason' in chooseCut(thread(messages))).toBe(true)
  })
})

describe('o que o modelo recebe', () => {
  const messages = [user('u1', 'antigo'), assistant('a1', 'resposta antiga'), user('u2', 'recente'), assistant('a2', 'resposta recente')]

  it('is the messages themselves when nothing was compacted', () => {
    const t = thread(messages)
    expect(viewOf(t)).toBe(t.messages)
  })

  it('drops what the summary covers and carries the summary in the first kept message', () => {
    const view = viewOf(thread(messages, [compaction(2, 'O usuário pediu X.')]))
    expect(view.map((message) => message.id)).toEqual(['u2', 'a2'])
    expect(view[0].parts[0]).toMatchObject({ type: 'text', text: summaryNote('O usuário pediu X.') })
    expect(view[0].parts[1]).toMatchObject({ type: 'text', text: 'recente' })
    expect(JSON.stringify(view)).not.toContain('antigo')
  })

  it('never changes the thread, and gives the same bytes every time', () => {
    const t = thread(messages, [compaction(2)])
    const before = JSON.stringify(t)
    const first = JSON.stringify(viewOf(t))
    expect(JSON.stringify(t)).toBe(before)
    expect(JSON.stringify(viewOf(t))).toBe(first)
  })

  it('uses only the latest compaction, and keeps tool calls paired with their results', () => {
    const all = [user('u1', 'a'), assistant('a1', 'b'), user('u2', 'c'), call('c1', 't1'), result('r1', 't1'), assistant('a2', 'd'), user('u3', 'e')]
    const t = thread(all, [compaction(2, 'PRIMEIRO'), compaction(6, 'SEGUNDO')])
    const view = contextOf(viewOf(t))
    expect(view.map((message) => message.id)).toEqual(['u3'])
    expect(JSON.stringify(view)).toContain('SEGUNDO')
    expect(JSON.stringify(view)).not.toContain('PRIMEIRO')
    const mid = contextOf(viewOf(thread(all, [compaction(2)])))
    expect(mid.map((message) => message.id)).toEqual(['u2', 'c1', 'r1', 'a2', 'u3'])
  })
})

describe('texto para o resumo', () => {
  it('writes a transcript with roles, tool results shortened and files by name', () => {
    const long = { ...result('r1', 't1'), parts: [{ type: 'tool_result' as const, callId: 't1', name: 'read_file', content: 'x'.repeat(5000) }] }
    const text = transcriptOf([
      { ...user('u1', 'leia isto'), parts: [{ type: 'attachment', name: 'foto.png', mediaType: 'image/png', size: 3, ref: 'a'.repeat(64) }, { type: 'text', text: 'leia isto' }] },
      call('c1', 't1'), long, assistant('a1', 'pronto')
    ], 100)
    expect(text).toContain('## Usuário')
    expect(text).toContain('[anexo: foto.png]')
    expect(text).toContain('## Assistente')
    expect(text).toContain('[…cortado]')
    expect(text.length).toBeLessThan(1000)
  })

  it('keeps start and end when too long, and warns that the conversation is data', () => {
    const cut = fitText('A'.repeat(500) + 'B'.repeat(500), 200)
    expect(cut.startsWith('AAA')).toBe(true)
    expect(cut.endsWith('BBB')).toBe(true)
    expect(cut).toContain('omitido')
    const request = compactionRequestText([user('u1', 'oi'), assistant('a1', 'olá')], 'ANTES', { contextWindow: 10_000 })
    expect(request).toContain('<previous_summary>\nANTES')
    expect(request).toContain('<conversation>')
  })
})

describe('custo e medidor', () => {
  const info: ModelInfo = { provider: 'p', id: 'm', label: 'm', providerName: 'p', pricing: { input: 1, output: 2 } }
  const messages = [user('u1', 'a'), assistant('a1', 'b', { model: { provider: 'p', id: 'm' }, usage: { input: 900, output: 100 } }), user('u2', 'c')]

  it('counts the summary call in tokens and cost', () => {
    const base = summarizeUsage(messages, [info])
    const withSummary = summarizeUsage(messages, [info], [{ ...compaction(2), model: { provider: 'p', id: 'm' }, usage: { input: 1000, output: 50 }, messageCount: 3 }])
    expect(withSummary.input).toBe(base.input + 1000)
    expect(withSummary.cost).toBeGreaterThan(base.cost)
  })

  it('shows the estimated context after compacting until a real response arrives', () => {
    expect(summarizeUsage(messages, [info]).context).toBe(1000)
    const after = summarizeUsage(messages, [info], [{ ...compaction(2), messageCount: 3, contextAfter: 321 }])
    expect(after.context).toBe(321)
    const answered = [...messages, assistant('a2', 'd', { model: { provider: 'p', id: 'm' }, usage: { input: 400, output: 10 } })]
    expect(summarizeUsage(answered, [info], [{ ...compaction(2), messageCount: 3, contextAfter: 321 }]).context).toBe(410)
  })
})

describe('compactar de verdade, contra o servidor simulado', () => {
  let llm: MockLlm
  let workspace: string
  const CLAUDE: ModelRef = { provider: 'anthropic', id: 'claude-mock' }
  const GPT: ModelRef = { provider: 'openai', id: 'gpt-mock' }
  const ID = '00000000-0000-4000-8000-000000000004'

  beforeAll(async () => { llm = await startMockLlm() })
  afterAll(() => llm.close())
  beforeEach(async () => {
    llm.requests.length = 0
    workspace = await mkdtemp(path.join(tmpdir(), 'uni-compact-'))
  })
  afterEach(() => rm(workspace, { recursive: true, force: true }))

  function harness() {
    const events: UniEvent[] = []
    const activity: unknown[] = []
    const table: Record<string, { protocol: 'anthropic' | 'openai-responses'; baseUrl: string }> = {
      anthropic: { protocol: 'anthropic', baseUrl: `${llm.url}/anthropic` },
      openai: { protocol: 'openai-responses', baseUrl: `${llm.url}/openai/v1` }
    }
    const runner = new Runner({
      resolveModel: async (ref) => ({
        adapter: createAdapter({ id: ref.provider, official: false, apiKey: 'k', name: ref.provider, ...table[ref.provider] }),
        info: { ...ref, label: ref.id, providerName: ref.provider }
      }),
      toolsFor: () => workspaceTools(workspace),
      memory: () => '',
      emit: (event) => events.push(event),
      save: async () => undefined,
      requestApproval: async () => 'allow',
      activity: (_id, entry) => activity.push(entry)
    })
    const t = thread([])
    t.id = ID
    t.workspace = workspace
    const say = (text: string, model: ModelRef = CLAUDE) => runner.send(t, { threadId: ID, text, model, permissionMode: 'ask' })
    return { runner, t, say, events, activity }
  }

  const FILLER = ' com bastante texto para que o resumo seja bem menor do que o trecho original inteiro'

  it('summarizes the older rounds, keeps every message, and sends the summary instead', async () => {
    const { runner, t, say, activity, events } = harness()
    await say('PRIMEIRA-PERGUNTA' + FILLER)
    await say('SEGUNDA-PERGUNTA' + FILLER)
    await say('TERCEIRA-PERGUNTA' + FILLER)
    const messagesBefore = JSON.stringify(t.messages)

    await runner.compact(t, CLAUDE)

    // Nothing was removed or rewritten.
    expect(JSON.stringify(t.messages)).toBe(messagesBefore)
    expect(t.compactions).toHaveLength(1)
    expect(t.compactions![0]).toMatchObject({ upTo: 4, summary: 'RESUMO-SIMULADO: pediu os pontos A e B.' })
    expect(activity).toContainEqual(expect.objectContaining({ type: 'compact', upTo: 4, summarized: 4 }))
    // The divider in the conversation says it, so there is no separate notice.
    expect(events.some((event) => event.type === 'notice')).toBe(false)

    // The summary request carried the older rounds as data, and not the last one.
    const summaryRequest = JSON.stringify(llm.last('anthropic')!.body)
    expect(summaryRequest).toContain('PRIMEIRA-PERGUNTA')
    expect(summaryRequest).toContain('SEGUNDA-PERGUNTA')
    expect(summaryRequest).not.toContain('TERCEIRA-PERGUNTA')

    // The next turn gets the summary and the last round, and not the old rounds.
    await say('QUARTA-PERGUNTA' + FILLER)
    const next = JSON.stringify(llm.last('anthropic')!.body)
    expect(next).toContain('RESUMO-SIMULADO')
    expect(next).toContain('TERCEIRA-PERGUNTA')
    expect(next).toContain('QUARTA-PERGUNTA')
    expect(next).not.toContain('PRIMEIRA-PERGUNTA')
    expect(next).not.toContain('SEGUNDA-PERGUNTA')
    expect(t.messages.length).toBe(JSON.parse(messagesBefore).length + 2)
  })

  it('lets another model take over from the summary', async () => {
    const { runner, t, say } = harness()
    await say('PRIMEIRA-PERGUNTA' + FILLER)
    await say('SEGUNDA-PERGUNTA' + FILLER)
    await runner.compact(t, CLAUDE)
    await say('TERCEIRA-PERGUNTA' + FILLER, GPT)
    const body = JSON.stringify(llm.last('openai-responses')!.body)
    expect(body).toContain('RESUMO-SIMULADO')
    expect(body).toContain('SEGUNDA-PERGUNTA')
    expect(body).not.toContain('PRIMEIRA-PERGUNTA')
  })

  it('compacts again on top of the previous summary', async () => {
    const { runner, t, say } = harness()
    for (const n of ['A', 'B', 'C']) await say(`PERGUNTA-${n}` + FILLER)
    await runner.compact(t, CLAUDE)
    for (const n of ['D', 'E']) await say(`PERGUNTA-${n}` + FILLER)
    await runner.compact(t, CLAUDE)
    expect(t.compactions!.map((entry) => entry.upTo)).toEqual([4, 8])
    const request = JSON.stringify(llm.requests.filter((entry) => entry.protocol === 'anthropic').at(-1)!.body)
    expect(request).toContain('previous_summary')
    expect(request).toContain('RESUMO-SIMULADO')
  })

  it('refuses with a reason when there is nothing to summarize, and while a run is going', async () => {
    const { runner, t, say } = harness()
    await say('só uma rodada' + FILLER)
    await expect(runner.compact(t, CLAUDE)).rejects.toThrow(/só uma rodada/)
    expect(t.compactions).toBeUndefined()
  })
})
