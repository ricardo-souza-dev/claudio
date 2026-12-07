import { describe, expect, it } from 'vitest'
import { describeEntry, inputDetail, summarizeActivity, type ActivityEntry } from '../src/shared/activity'
import type { ModelInfo, ModelRef } from '../src/shared/types'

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
    expect(describeEntry(e({ type: 'revert', id: 'x', path: 'a.txt', status: 'changed-since' }))!.detail).toContain('mudou depois')
    expect(describeEntry(e({ type: 'compact', upTo: 2, summarized: 2, model: CLAUDE }))!.detail).toBe('2 mensagens resumidas')
    expect(describeEntry(e({ type: 'turn', model: CLAUDE }))).toBeNull()
    expect(describeEntry(e({ type: 'run', phase: 'start', model: CLAUDE, mode: 'ask' }))).toBeNull()
    expect(describeEntry(e({ type: 'change', id: 'x', callId: 'c', tool: 'write_file', path: 'a', before: null, after: null, restorable: true }))).toBeNull()
  })
})
