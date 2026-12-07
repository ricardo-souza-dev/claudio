import { describe, expect, it } from 'vitest'
import { comparePlan, previousStart, spendByPeriod, spendByProject, spendByTask, startOf, totalOf, type SpendRecord } from '../src/shared/spending'
import type { ModelInfo } from '../src/shared/types'

const model = (id: string, input?: number): ModelInfo => ({ id, provider: 'p', label: id, providerName: 'P', pricing: input === undefined ? undefined : { input, output: input * 5 } })
const models = [model('barato', 1), model('sem-preco')]
const at = (y: number, m: number, d: number, h = 12): number => new Date(y, m - 1, d, h).getTime()
const rec = (when: number, id: string, workspace: string | null, input = 1_000_000, output = 0, threadId = 't1', taskId: string | null = null): SpendRecord => ({
  at: when, threadId, workspace, taskId, model: { provider: 'p', id }, usage: { input, output }
})

describe('gastos por período', () => {
  // 2026-12-09 is a Wednesday.
  const now = at(2026, 12, 9)

  it('starts weeks on Monday and months on the 1st, in local time', () => {
    expect(startOf(now, 'day')).toBe(at(2026, 12, 9, 0))
    expect(startOf(now, 'week')).toBe(at(2026, 12, 7, 0))
    expect(startOf(at(2026, 12, 13), 'week')).toBe(at(2026, 12, 7, 0))
    expect(startOf(now, 'month')).toBe(at(2026, 12, 1, 0))
    expect(previousStart(at(2026, 1, 1, 0), 'month')).toBe(at(2025, 12, 1, 0))
  })

  it('sums by day, newest first, with quiet days as zero', () => {
    const buckets = spendByPeriod([rec(at(2026, 12, 9, 8), 'barato', 'a'), rec(at(2026, 12, 9, 11), 'barato', 'a', 500_000, 100_000), rec(at(2026, 12, 7), 'barato', 'a')], models, 'day', now, 4)
    expect(buckets.map((b) => b.responses)).toEqual([2, 0, 1, 0])
    expect(buckets[0].cost).toBeCloseTo(1 + 0.5 + 0.5, 6)
    expect(buckets[1].cost).toBe(0)
  })

  it('groups a week and ignores what is older than the window or in the future', () => {
    const records = [rec(at(2026, 12, 7), 'barato', 'a'), rec(at(2026, 12, 9), 'barato', 'a'), rec(at(2026, 12, 6), 'barato', 'a'), rec(at(2026, 1, 1), 'barato', 'a'), rec(now + 3600_000, 'barato', 'a')]
    const buckets = spendByPeriod(records, models, 'week', now, 2)
    expect(buckets.map((b) => b.responses)).toEqual([2, 1])
  })

  it('keeps months apart across a year boundary', () => {
    const buckets = spendByPeriod([rec(at(2026, 1, 15), 'barato', 'a'), rec(at(2025, 12, 31), 'barato', 'a')], models, 'month', at(2026, 1, 20), 2)
    expect(buckets.map((b) => b.responses)).toEqual([1, 1])
  })

  it('marks responses of models without a price instead of counting them as free', () => {
    const [today] = spendByPeriod([rec(now, 'barato', 'a'), rec(now, 'sem-preco', 'a'), rec(now, 'desconhecido', 'a')], models, 'day', now, 1)
    expect(today).toMatchObject({ responses: 3, unpriced: 2 })
    expect(today.cost).toBeCloseTo(1, 6)
  })

  it('totals and ranks projects, counting each conversation once', () => {
    const records = [rec(now, 'barato', '/p/grande', 3_000_000, 0, 'a'), rec(now, 'barato', '/p/grande', 1_000_000, 0, 'a'), rec(now, 'barato', '/p/grande', 1_000_000, 0, 'b'), rec(now, 'barato', '/p/pequeno'), rec(now, 'barato', null), rec(at(2026, 11, 1), 'barato', '/p/antigo')]
    const projects = spendByProject(records, models, at(2026, 12, 1))
    expect(projects.map((p) => p.workspace)).toEqual(['/p/grande', '/p/pequeno', null])
    expect(projects[0]).toMatchObject({ conversations: 2, responses: 3 })
    expect(projects[0].cost).toBeCloseTo(5, 6)
    expect(spendByProject(records, models, null)).toHaveLength(4)
    expect(totalOf(projects).responses).toBe(5)
  })
})

describe('gastos por tarefa', () => {
  const now = at(2026, 12, 9)
  const task = (id: string, text: string, when = now) => ({ id, threadId: 't1', title: 'Conversa', text, at: when })

  it('adds up every response of a request and ranks the dearest first', () => {
    const records = [
      rec(now, 'barato', 'a', 1_000_000, 0, 't1', 'u1'),
      rec(now, 'barato', 'a', 1_000_000, 0, 't1', 'u1'),
      rec(now, 'barato', 'a', 500_000, 0, 't1', 'u2'),
      rec(now, 'barato', 'a', 700_000, 0, 't1', null)
    ]
    const report = spendByTask({ records, tasks: [task('u1', 'refatorar'), task('u2', 'oi')] }, models, null, 5)
    expect(report.top.map((item) => [item.task.text, item.responses])).toEqual([['refatorar', 2], ['oi', 1]])
    expect(report.top[0].cost).toBeCloseTo(2, 6)
    expect(report.count).toBe(2)
    expect(report.average).toBeCloseTo(1.25, 6)
  })

  it('limits the list, respects the interval and leaves out tasks without a price from the average', () => {
    const records = [
      rec(now, 'barato', 'a', 1_000_000, 0, 't1', 'u1'),
      rec(now, 'sem-preco', 'a', 1_000_000, 0, 't1', 'u2'),
      rec(at(2026, 10, 1), 'barato', 'a', 9_000_000, 0, 't1', 'u3')
    ]
    const data = { records, tasks: [task('u1', 'a'), task('u2', 'b'), task('u3', 'c')] }
    const report = spendByTask(data, models, at(2026, 12, 1), 1)
    expect(report.top).toHaveLength(1)
    expect(report.count).toBe(2)
    expect(report.average).toBeCloseTo(1, 6)
    expect(spendByTask(data, models, at(2026, 12, 1), 5).top.find((item) => item.task.id === 'u2')?.unpriced).toBe(1)
    expect(spendByTask({ records: [], tasks: [] }, models, null, 5)).toEqual({ top: [], count: 0, average: null })
  })
})

describe('comparação com o plano', () => {
  it('projects the month from the pace so far', () => {
    // Ten days into a 31-day month: 50 dollars so far is 155 at this pace.
    const result = comparePlan(50, 100, at(2026, 12, 11, 0))
    expect(result.projected).toBeCloseTo(155, 6)
    expect(result.difference).toBeCloseTo(55, 6)
  })

  it('does not project from the first days, and says how far from the plan the spending already is', () => {
    const result = comparePlan(30, 100, at(2026, 12, 2, 0))
    expect(result.projected).toBeNull()
    expect(result.difference).toBe(-70)
  })
})
