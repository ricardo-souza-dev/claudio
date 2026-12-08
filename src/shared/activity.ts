import { modelKey, type ModelInfo, type ModelRef, type PermissionMode, type StopReason, type Usage, type Risk } from './types'
import { usageCost } from './usage'

export type ToolDecision = 'auto' | 'approved' | 'approved-always' | 'denied' | 'blocked' | 'invalid'

interface Base {
  v: 1
  at: number
}

export type ActivityEntry =
  | (Base & { type: 'run'; phase: 'start'; model: ModelRef; mode: PermissionMode })
  | (Base & { type: 'run'; phase: 'end'; outcome: 'completed' | 'aborted' | 'error'; durationMs: number })
  | (Base & { type: 'turn'; model: ModelRef; usage?: Usage; stop?: StopReason })
  | (Base & { type: 'change'; id: string; callId: string; tool: string; path: string; before: string | null; after: string | null; restorable: boolean })
  | (Base & { type: 'compact'; upTo: number; summarized: number; model: ModelRef; usage?: Usage })
  | (Base & { type: 'revert'; id: string; path: string; status: string })
  /** The project's check after the agent edited files. The command is the person's, never output. */
  | (Base & { type: 'check'; command: string; passed: boolean; round: number; durationMs: number })
  | (Base & { type: 'tool'; callId: string; tool: string; risk?: Risk; decision: ToolDecision; input?: unknown; isError: boolean; durationMs: number })

/** What callers pass in: version and time are added when it is written. */
export type ActivityInput = ActivityEntry extends infer E ? (E extends Base ? Omit<E, 'v' | 'at'> : never) : never


export interface ModelActivity {
  model: ModelRef
  turns: number
  input: number
  output: number
  cached: number
  /** Null when this model has no known price. */
  cost: number | null
}

export interface ActivitySummary {
  runs: number
  turns: number
  compactions: number
  tools: { total: number; errors: number; byDecision: Record<ToolDecision, number>; byTool: { tool: string; count: number }[] }
  files: { changed: number; reverted: number }
  models: ModelActivity[]
  /** Sum of the known costs. */
  cost: number
  costComplete: boolean
}

const DECISIONS: ToolDecision[] = ['auto', 'approved', 'approved-always', 'denied', 'blocked', 'invalid']

/** What the log says in numbers: runs, tool decisions, files touched, and tokens and cost by model. */
export function summarizeActivity(entries: ActivityEntry[], models: ModelInfo[]): ActivitySummary {
  const prices = new Map(models.map((model) => [modelKey(model), model.pricing]))
  const byDecision = Object.fromEntries(DECISIONS.map((decision) => [decision, 0])) as Record<ToolDecision, number>
  const byTool = new Map<string, number>()
  const byModel = new Map<string, ModelActivity>()
  const changed = new Set<string>()
  const summary: ActivitySummary = {
    runs: 0, turns: 0, compactions: 0, cost: 0, costComplete: true,
    tools: { total: 0, errors: 0, byDecision, byTool: [] }, files: { changed: 0, reverted: 0 }, models: []
  }

  const count = (model: ModelRef, usage: Usage | undefined, isTurn: boolean): void => {
    const key = modelKey(model)
    const row = byModel.get(key) ?? { model, turns: 0, input: 0, output: 0, cached: 0, cost: 0 }
    if (isTurn) row.turns++
    if (usage) {
      row.input += usage.input
      row.output += usage.output
      row.cached += usage.cached ?? 0
      const price = prices.get(key)
      if (price && row.cost !== null) row.cost += usageCost(usage, price)
      else row.cost = null
    }
    byModel.set(key, row)
  }

  for (const entry of entries) {
    switch (entry.type) {
      case 'run':
        if (entry.phase === 'start') summary.runs++
        break
      case 'turn':
        summary.turns++
        count(entry.model, entry.usage, true)
        break
      case 'compact':
        summary.compactions++
        count(entry.model, entry.usage, false)
        break
      case 'tool':
        summary.tools.total++
        byDecision[entry.decision]++
        // A refusal or a block is an error result too, but it already has its own count.
        if (entry.isError && (entry.decision === 'auto' || entry.decision === 'approved' || entry.decision === 'approved-always')) summary.tools.errors++
        byTool.set(entry.tool, (byTool.get(entry.tool) ?? 0) + 1)
        break
      case 'change':
        changed.add(entry.path)
        break
      case 'revert':
        if (entry.status === 'restored' || entry.status === 'removed') summary.files.reverted++
        break
    }
  }
  summary.files.changed = changed.size
  summary.tools.byTool = [...byTool].map(([tool, n]) => ({ tool, count: n })).sort((a, b) => b.count - a.count || a.tool.localeCompare(b.tool))
  summary.models = [...byModel.values()].sort((a, b) => b.input + b.output - (a.input + a.output))
  for (const row of summary.models) {
    if (row.cost === null) summary.costComplete = false
    else summary.cost += row.cost
  }
  return summary
}

export type Tone = 'ok' | 'warn' | 'bad' | 'neutral'

export interface TimelineItem {
  at: number
  tone: Tone
  /** Short label for the kind of event. */
  label: string
  /** What it was about: a path, a command, a count. */
  detail: string
  /** True for what the person is likely looking for: refusals, blocks and errors. */
  attention: boolean
}

export const DECISION_LABELS: Record<ToolDecision, string> = {
  auto: 'automático',
  approved: 'aprovado',
  'approved-always': 'sempre permitido',
  denied: 'negado',
  blocked: 'bloqueado',
  invalid: 'argumentos inválidos'
}

const OUTCOME_LABELS = { completed: 'concluída', aborted: 'interrompida', error: 'com erro' } as const
const REVERT_LABELS: Record<string, string> = {
  restored: 'restaurado', removed: 'removido', 'changed-since': 'mudou depois, não alterado', 'no-backup': 'sem cópia', unrestorable: 'sem como desfazer', error: 'erro'
}
const MAX_DETAIL = 90

function clip(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > MAX_DETAIL ? `${line.slice(0, MAX_DETAIL - 1)}…` : line
}

/** The one thing worth showing of a tool's arguments. */
export function inputDetail(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const record = input as Record<string, unknown>
  for (const key of ['path', 'command', 'pattern', 'url']) {
    if (typeof record[key] === 'string') return clip(record[key] as string)
  }
  const json = JSON.stringify(input)
  return json === '{}' ? '' : clip(json)
}

/** One line of the timeline, or null for events that only add noise (turns, run starts, per-file changes). */
export function describeEntry(entry: ActivityEntry): TimelineItem | null {
  switch (entry.type) {
    case 'tool': {
      const bad = entry.decision === 'denied' || entry.decision === 'blocked' || entry.decision === 'invalid'
      const tone: Tone = bad ? 'bad' : entry.isError ? 'warn' : 'neutral'
      return { at: entry.at, tone, label: `${entry.tool} · ${DECISION_LABELS[entry.decision]}${entry.isError && !bad ? ' · erro' : ''}`, detail: inputDetail(entry.input), attention: bad || entry.isError }
    }
    case 'run':
      if (entry.phase === 'start') return null
      return { at: entry.at, tone: entry.outcome === 'completed' ? 'ok' : entry.outcome === 'error' ? 'bad' : 'warn', label: `Execução ${OUTCOME_LABELS[entry.outcome]}`, detail: `${Math.round(entry.durationMs / 1000)}s`, attention: entry.outcome === 'error' }
    case 'revert':
      return { at: entry.at, tone: entry.status === 'restored' || entry.status === 'removed' ? 'ok' : 'warn', label: 'Desfeito', detail: `${entry.path} (${REVERT_LABELS[entry.status] ?? entry.status})`, attention: false }
    case 'compact':
      return { at: entry.at, tone: 'neutral', label: 'Conversa compactada', detail: `${entry.summarized} mensagens resumidas`, attention: false }
    case 'check':
      return { at: entry.at, tone: entry.passed ? 'ok' : 'warn', label: entry.passed ? 'Verificação passou' : 'Verificação falhou', detail: clip(entry.command), attention: !entry.passed }
    default:
      return null
  }
}
