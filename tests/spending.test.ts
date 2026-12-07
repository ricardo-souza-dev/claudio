import { describe, expect, it } from 'vitest'
import { previousStart, spendByPeriod, spendByProject, startOf, totalOf, type SpendRecord } from '../src/shared/spending'
import type { ModelInfo } from '../src/shared/types'

const model = (id: string, input?: number): ModelInfo => ({ id, provider: 'p', label: id, providerName: 'P', pricing: input === undefined ? undefined : { input, output: input * 5 } })
const models = [model('barato', 1), model('sem-preco')]
const at = (y: number, m: number, d: number, h = 12): number => new Date(y, m - 1, d, h).getTime()
const rec = (when: number, id: string, workspace: string | null, input = 1_000_000, output = 0, threadId = 't1'): SpendRecord => ({
  at: when, threadId, workspace, model: { provider: 'p', id }, usage: { input, output }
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
