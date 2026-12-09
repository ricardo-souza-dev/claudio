import { usageCost } from './usage'
import { modelKey, type ModelInfo, type ModelRef, type Usage } from './types'

/** One paid model call, taken from the saved conversations. Prices are applied later. */
export interface SpendRecord {
  at: number
  threadId: string
  workspace: string | null
  model?: ModelRef
  usage: Usage
  /** The user message this answer works on, so the cost of a whole task can be added up. */
  taskId: string | null
}

/** A request the person made: what they asked, and in which conversation. */
export interface SpendTask {
  id: string
  threadId: string
  title: string
  text: string
  at: number
  /** From a deleted conversation: only when it was and what it cost are left, no text. */
  deleted?: boolean
}

export interface SpendData {
  records: SpendRecord[]
  tasks: SpendTask[]
}

export type Period = 'day' | 'week' | 'month'

export interface Spend {
  cost: number
  input: number
  output: number
  responses: number
  /** Responses whose model has no known price: their cost is not in `cost`. */
  unpriced: number
}

export interface SpendBucket extends Spend {
  /** Local start of the day, of the week (Monday) or of the month. */
  start: number
}

export interface ProjectSpend extends Spend {
  workspace: string | null
  conversations: number
}

const empty = (): Spend => ({ cost: 0, input: 0, output: 0, responses: 0, unpriced: 0 })

export function startOf(at: number, period: Period): number {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  if (period === 'week') date.setDate(date.getDate() - ((date.getDay() + 6) % 7))
  if (period === 'month') date.setDate(1)
  return date.getTime()
}

/** The start of the period before this one, in local time (days are not always 24 hours). */
export function previousStart(start: number, period: Period): number {
  const date = new Date(start)
  if (period === 'month') date.setMonth(date.getMonth() - 1)
  else date.setDate(date.getDate() - (period === 'week' ? 7 : 1))
  return date.getTime()
}

function add(spend: Spend, record: SpendRecord, prices: Map<string, ModelInfo['pricing']>): void {
  spend.responses += 1
  spend.input += record.usage.input
  spend.output += record.usage.output
  const price = record.model ? prices.get(modelKey(record.model)) : undefined
  if (price) spend.cost += usageCost(record.usage, price)
  else spend.unpriced += 1
}

const priceMap = (models: ModelInfo[]): Map<string, ModelInfo['pricing']> => new Map(models.map((model) => [modelKey(model), model.pricing]))

/**
 * Totals for the latest `count` periods, newest first, empty ones included so a quiet day shows
 * as zero. Today's prices are applied to old responses too: a price change rewrites the past.
 */
export function spendByPeriod(records: SpendRecord[], models: ModelInfo[], period: Period, now: number, count: number): SpendBucket[] {
  const prices = priceMap(models)
  const buckets: SpendBucket[] = []
  let start = startOf(now, period)
  for (let index = 0; index < count; index++) {
    buckets.push({ start, ...empty() })
    start = previousStart(start, period)
  }
  const oldest = buckets.at(-1)!.start
  const byStart = new Map(buckets.map((bucket) => [bucket.start, bucket]))
  for (const record of records) {
    if (record.at < oldest || record.at > now) continue
    const bucket = byStart.get(startOf(record.at, period))
    if (bucket) add(bucket, record, prices)
  }
  return buckets
}

/** Totals per project folder since `since` (all time when null), the dearest first. */
export function spendByProject(records: SpendRecord[], models: ModelInfo[], since: number | null): ProjectSpend[] {
  const prices = priceMap(models)
  const projects = new Map<string, ProjectSpend & { threads: Set<string> }>()
  for (const record of records) {
    if (since !== null && record.at < since) continue
    const key = record.workspace ?? ''
    let project = projects.get(key)
    if (!project) {
      project = { workspace: record.workspace, conversations: 0, threads: new Set(), ...empty() }
      projects.set(key, project)
    }
    project.threads.add(record.threadId)
    add(project, record, prices)
  }
  return [...projects.values()]
    .map(({ threads, ...project }) => ({ ...project, conversations: threads.size }))
    .sort((a, b) => b.cost - a.cost || b.responses - a.responses)
}

export function totalOf(items: Spend[]): Spend {
  return items.reduce((sum, item) => ({ cost: sum.cost + item.cost, input: sum.input + item.input, output: sum.output + item.output, responses: sum.responses + item.responses, unpriced: sum.unpriced + item.unpriced }), empty())
}

export interface TaskSpend extends Spend {
  task: SpendTask
}

export interface TasksReport {
  /** The dearest tasks, most expensive first. */
  top: TaskSpend[]
  /** Tasks with at least one response in the interval. */
  count: number
  /** Mean over the tasks whose cost is complete; null when there are none. */
  average: number | null
}

/** The cost of each request the person made: every response until their next message. */
export function spendByTask(data: SpendData, models: ModelInfo[], since: number | null, limit: number): TasksReport {
  const prices = priceMap(models)
  const tasks = new Map(data.tasks.map((task) => [task.id, task]))
  const spends = new Map<string, TaskSpend>()
  for (const record of data.records) {
    if (since !== null && record.at < since) continue
    const task = record.taskId ? tasks.get(record.taskId) : undefined
    if (!task) continue
    let spend = spends.get(task.id)
    if (!spend) {
      spend = { task, ...empty() }
      spends.set(task.id, spend)
    }
    add(spend, record, prices)
  }
  const all = [...spends.values()]
  const complete = all.filter((spend) => spend.unpriced === 0)
  return {
    top: all.sort((a, b) => b.cost - a.cost || b.responses - a.responses).slice(0, limit),
    count: all.length,
    average: complete.length > 0 ? complete.reduce((sum, spend) => sum + spend.cost, 0) / complete.length : null
  }
}

export interface PlanComparison {
  /** Spent so far this month, at API prices. */
  spent: number
  /** Where the month would end at this pace; null in the first days, when a pace means little. */
  projected: number | null
  plan: number
  /** Positive when the API costs more than the plan, using the projection when there is one. */
  difference: number
}

const MIN_DAYS_FOR_PROJECTION = 3

/** The API cost of this month next to what the person pays for a monthly plan. */
export function comparePlan(spent: number, plan: number, now: number): PlanComparison {
  const start = startOf(now, 'month')
  const date = new Date(now)
  const daysInMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  const elapsed = (now - start) / 86_400_000
  const projected = elapsed >= MIN_DAYS_FOR_PROJECTION ? (spent / elapsed) * daysInMonth : null
  return { spent, projected, plan, difference: (projected ?? spent) - plan }
}
