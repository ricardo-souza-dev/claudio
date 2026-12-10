import { describe, expect, it } from 'vitest'
import { describeEntry, inputDetail, summarizeActivity, type ActivityEntry } from '../src/shared/activity'
import type { ModelInfo, ModelRef, Usage } from '../src/shared/types'

const CLAUDE: ModelRef = { provider: 'anthropic', id: 'claude-x' }
const OTHER: ModelRef = { provider: 'openai', id: 'sem-preco' }
const info = (ref: ModelRef, pricing?: ModelInfo['pricing']): ModelInfo => ({ ...ref, label: ref.id, providerName: ref.provider, pricing })
const models = [info(CLAUDE, { input: 3, output: 15, cacheRead: 0.3 }), info(OTHER)]

let at = 0
const e = (entry: Record<string, unknown>): ActivityEntry => ({ v: 1, at: ++at, ...entry }) as unknown as ActivityEntry
const tool = (decision: 'auto' | 'approved' | 'approved-always' | 'denied' | 'blocked' | 'invalid', extra: { tool?: string; isError?: boolean; input?: unknown } = {}) =>
  e({ type: 'tool', callId: 'c', tool: extra.tool ?? 'read_file', decision, input: extra.input, isError: extra.isError ?? false, durationMs: 1 })

describe('summarizeActivity', () => {
  const entries: ActivityEntry[] = [
    e({ type: 'run', phase: 'start', model: CLAUDE, mode: 'ask' }),
    e({ type: 'turn', model: CLAUDE, usage: { input: 1_000_000, output: 100_000, cached: 500_000 } }),
    tool('auto'),
    tool('auto', { isError: true }),
    tool('approved', { tool: 'write_file' }),
    tool('approved-always', { tool: 'write_file' }),
    tool('denied', { tool: 'run_command' }),
    tool('blocked', { tool: 'write_file', isError: true }),
    e({ type: 'change', id: 'x1', callId: 'c', tool: 'write_file', path: 'a.txt', before: null, after: 'h', restorable: true }),
    e({ type: 'change', id: 'x2', callId: 'c', tool: 'write_file', path: 'a.txt', before: 'h', after: 'h2', restorable: true }),
    e({ type: 'change', id: 'x3', callId: 'c', tool: 'write_file', path: 'b.txt', before: null, after: 'h', restorable: true }),
    e({ type: 'revert', id: 'x2', path: 'a.txt', status: 'restored' }),
    e({ type: 'revert', id: 'x3', path: 'b.txt', status: 'changed-since' }),
    e({ type: 'turn', model: OTHER, usage: { input: 10, output: 5 } }),
    e({ type: 'compact', upTo: 4, summarized: 4, model: CLAUDE, usage: { input: 1000, output: 200 } }),
    e({ type: 'run', phase: 'end', outcome: 'completed', durationMs: 5000 })
  ]
  const summary = summarizeActivity(entries, models)

  it('counts runs, turns, tools by decision and by name, and errors (without counting refusals twice)', () => {
    expect(summary).toMatchObject({ runs: 1, turns: 2, compactions: 1 })
    expect(summary.tools.total).toBe(6)
    expect(summary.tools.errors).toBe(1)
    expect(summary.tools.byDecision).toMatchObject({ auto: 2, approved: 1, 'approved-always': 1, denied: 1, blocked: 1, invalid: 0 })
    expect(summary.tools.byTool[0]).toEqual({ tool: 'write_file', count: 3 })
  })

  it('counts distinct files changed and only the reverts that actually happened', () => {
    expect(summary.files).toEqual({ changed: 2, reverted: 1 })
  })

  it('prices each model with its own prices, including the summary call, and flags unknown prices', () => {
    const claude = summary.models.find((row) => row.model.id === 'claude-x')!
    // 1.5M-in with 500k cached: 500k*3 + 500k*0.3 + 100k*15, per million, plus the summary call.
    const turnCost = (500_000 * 3 + 500_000 * 0.3 + 100_000 * 15) / 1_000_000
    const compactCost = (1000 * 3 + 200 * 15) / 1_000_000
    expect(claude.cost).toBeCloseTo(turnCost + compactCost, 6)
    expect(claude.turns).toBe(1)
    expect(summary.models.find((row) => row.model.id === 'sem-preco')!.cost).toBeNull()
    expect(summary.costComplete).toBe(false)
    expect(summary.cost).toBeCloseTo(claude.cost!, 6)
  })

  it('is empty and complete for an empty log', () => {
    expect(summarizeActivity([], models)).toMatchObject({ runs: 0, turns: 0, cost: 0, costComplete: true, files: { changed: 0, reverted: 0 } })
    expect(summarizeActivity([], models).cache).toMatchObject({ read: 0, input: 0, lost: 0, tokens: 0, extraCost: 0 })
  })
})

describe('cache nas respostas', () => {
  const SONNET: ModelRef = { provider: 'anthropic', id: 'sonnet-x' }
  const cachePrice = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }
  const priced = [info(CLAUDE, cachePrice), info(SONNET, cachePrice), info(OTHER)]
  const MIN = 60_000
  const turn = (minute: number, model: ModelRef, usage: Usage): ActivityEntry => ({ v: 1, at: minute * MIN, type: 'turn', model, usage })
  const entries: ActivityEntry[] = [
    turn(0, CLAUDE, { input: 10_000, output: 100, cacheWrite: 10_000 }), // the first answer has nothing to read
    turn(1, CLAUDE, { input: 12_000, output: 100, cached: 10_000, cacheWrite: 2000 }), // read what the first wrote
    turn(9, CLAUDE, { input: 13_000, output: 100, cacheWrite: 13_000 }), // 8 minutes later: expired
    turn(10, CLAUDE, { input: 14_000, output: 100, cached: 1000 }), // a minute later, and still lost
    turn(11, SONNET, { input: 15_000, output: 100, cacheWrite: 15_000 }), // another model has no cache yet
    { v: 1, at: 12 * MIN, type: 'compact', upTo: 2, summarized: 2, model: SONNET },
    turn(13, SONNET, { input: 3000, output: 100, cacheWrite: 3000 }), // the summary changed the prefix
    turn(14, OTHER, { input: 50_000, output: 10 }),
    turn(15, OTHER, { input: 60_000, output: 10 }) // this model never showed it caches
  ]
  const { cache, outputCost } = summarizeActivity(entries, priced)

  it('finds the answers that sent again, without the cache, what the previous one had cached, and why', () => {
    expect(cache.lost).toBe(4)
    expect(cache.byCause).toEqual({ pause: 1, other: 1, model: 1, compact: 1, tools: 0, effort: 0 })
    // What each should have read: 12k, 13k minus the 1k read, 14k, and the 3k of the compacted prompt.
    expect(cache.tokens).toBe(12_000 + 12_000 + 14_000 + 3000)
    expect(cache.extraCost).toBeCloseTo((41_000 * (3.75 - 0.3)) / 1_000_000, 8)
  })

  it('reports how much of the prompts came from the cache, and the output share of the cost', () => {
    expect(cache.read).toBe(11_000)
    expect(cache.input).toBe(10_000 + 12_000 + 13_000 + 14_000 + 15_000 + 3000 + 50_000 + 60_000)
    expect(outputCost).toBeCloseTo((600 * 15) / 1_000_000, 8)
  })

  it('blames the tool list or the strength when a new run changed them, before blaming the pause', () => {
    const start = (minute: number, extra: Record<string, unknown>): ActivityEntry => ({ v: 1, at: minute * MIN, type: 'run', phase: 'start', model: CLAUDE, mode: 'ask', ...extra }) as unknown as ActivityEntry
    const log: ActivityEntry[] = [
      start(0, { tools: 'aaa', effort: 'high' }),
      turn(0, CLAUDE, { input: 10_000, output: 100, cacheWrite: 10_000 }),
      start(1, { tools: 'bbb', effort: 'high' }), // a server connected: the definitions changed
      turn(1, CLAUDE, { input: 11_000, output: 100, cacheWrite: 11_000 }),
      start(20, { tools: 'bbb', effort: 'low' }), // 19 minutes later, and the strength changed too
      turn(20, CLAUDE, { input: 12_000, output: 100, cacheWrite: 12_000 }),
      start(40, { tools: 'bbb', effort: 'low' }), // only time went by
      turn(40, CLAUDE, { input: 13_000, output: 100, cacheWrite: 13_000 }),
      { v: 1, at: 41 * MIN, type: 'run', phase: 'start', model: CLAUDE, mode: 'ask' }, // an older log says nothing
      turn(41, CLAUDE, { input: 14_000, output: 100, cacheWrite: 14_000 })
    ]
    expect(summarizeActivity(log, priced).cache.byCause).toEqual({ tools: 1, effort: 1, pause: 1, other: 1, model: 0, compact: 0 })
  })

  it('gives OpenAI from GPT-5.6 on its 30-minute cache before calling a gap a pause', () => {
    const GPT: ModelRef = { provider: 'openai', id: 'gpt-6.1-terra' }
    const OLD: ModelRef = { provider: 'openai', id: 'gpt-4o' }
    const log = (model: ModelRef, gap: number): ActivityEntry[] => [
      turn(0, model, { input: 10_000, output: 100, cacheWrite: 10_000 }),
      turn(gap, model, { input: 11_000, output: 100, cacheWrite: 11_000 })
    ]
    const causes = (model: ModelRef, gap: number) => summarizeActivity(log(model, gap), [info(GPT, cachePrice), info(OLD, cachePrice)]).cache.byCause
    expect(causes(GPT, 13)).toMatchObject({ pause: 0, other: 1 })
    expect(causes(GPT, 31)).toMatchObject({ pause: 1, other: 0 })
    expect(causes(OLD, 13)).toMatchObject({ pause: 1, other: 0 })
  })

  it('leaves the extra cost unknown when a model without a price lost its cache', () => {
    const unpriced = summarizeActivity(entries, [info(CLAUDE, cachePrice), info(OTHER)])
    expect(unpriced.cache.lost).toBe(4)
    expect(unpriced.cache.extraCost).toBeNull()
  })
})

describe('describeEntry', () => {
  it('marks refusals, blocks, bad arguments and errors as needing attention, and plain successes not', () => {
    expect(describeEntry(tool('denied'))).toMatchObject({ tone: 'bad', attention: true })
    expect(describeEntry(tool('blocked'))).toMatchObject({ tone: 'bad', attention: true })
    expect(describeEntry(tool('invalid'))).toMatchObject({ attention: true })
    expect(describeEntry(tool('approved', { isError: true }))).toMatchObject({ tone: 'warn', attention: true })
    expect(describeEntry(tool('auto'))).toMatchObject({ tone: 'neutral', attention: false })
    expect(describeEntry(tool('approved', { tool: 'write_file' }))!.label).toBe('write_file · aprovado')
  })

  it('shows the path or the command of a call, shortened', () => {
    expect(inputDetail({ path: 'src/a.ts', content: '[900 caracteres]' })).toBe('src/a.ts')
    expect(inputDetail({ command: 'npm test' })).toBe('npm test')
    expect(inputDetail({ command: 'x'.repeat(300) }).length).toBeLessThanOrEqual(90)
    expect(inputDetail({})).toBe('')
    expect(inputDetail(undefined)).toBe('')
  })

  it('describes run ends, reverts and compactions, and skips turns, run starts and per-file changes', () => {
    expect(describeEntry(e({ type: 'run', phase: 'end', outcome: 'error', durationMs: 2000 }))).toMatchObject({ label: 'Execução com erro', detail: '2s', attention: true })
    expect(describeEntry(e({ type: 'run', phase: 'end', outcome: 'completed', durationMs: 3000, stop: 'step-limit' }))).toMatchObject({ label: 'Execução parou no limite de passos', tone: 'warn', attention: false })
    expect(describeEntry(e({ type: 'revert', id: 'x', path: 'a.txt', status: 'changed-since' }))!.detail).toContain('mudou depois')
    expect(describeEntry(e({ type: 'compact', upTo: 2, summarized: 2, model: CLAUDE }))!.detail).toBe('2 mensagens resumidas')
    expect(describeEntry(e({ type: 'turn', model: CLAUDE }))).toBeNull()
    expect(describeEntry(e({ type: 'run', phase: 'start', model: CLAUDE, mode: 'ask' }))).toBeNull()
    expect(describeEntry(e({ type: 'change', id: 'x', callId: 'c', tool: 'write_file', path: 'a', before: null, after: null, restorable: true }))).toBeNull()
  })
})
