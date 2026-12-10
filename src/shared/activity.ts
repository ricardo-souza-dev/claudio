import { modelKey, type Effort, type ModelInfo, type ModelRef, type PermissionMode, type RunStop, type StopReason, type Usage, type Risk } from './types'
import { cacheLifeMs, effectivePrice, usageCost } from './usage'

export type ToolDecision = 'auto' | 'approved' | 'approved-always' | 'denied' | 'blocked' | 'invalid'

interface Base {
  v: 1
  at: number
}

export type ActivityEntry =
  /**
   * `tools` fingerprints the tool definitions the run sends and `effort` is the strength asked for:
   * both sit in the cached prefix, so a change explains a lost cache. Absent in older logs.
   */
  | (Base & { type: 'run'; phase: 'start'; model: ModelRef; mode: PermissionMode; tools?: string; effort?: Effort | null })
  | (Base & { type: 'run'; phase: 'end'; outcome: 'completed' | 'aborted' | 'error'; durationMs: number; stop?: RunStop })
  | (Base & { type: 'turn'; model: ModelRef; usage?: Usage; stop?: StopReason })
  | (Base & { type: 'change'; id: string; callId: string; tool: string; path: string; before: string | null; after: string | null; restorable: boolean })
  | (Base & { type: 'compact'; upTo: number; summarized: number; model: ModelRef; usage?: Usage })
  | (Base & { type: 'revert'; id: string; path: string; status: string })
  /** The project's check after the agent edited files. The command is the person's, never output. */
  | (Base & { type: 'check'; command: string; passed: boolean; round: number; durationMs: number })
  | (Base & { type: 'tool'; callId: string; tool: string; risk?: Risk; decision: ToolDecision; input?: unknown; isError: boolean; durationMs: number })
  /** The person ran a skill with /name: which one and from which folder, never its instructions. */
  | (Base & { type: 'skill'; name: string; source: string })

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

/** Why an answer could not read the cache the previous one left. */
export type CacheLossCause = 'model' | 'compact' | 'pause' | 'tools' | 'effort' | 'other'

export interface CacheSummary {
  /** Prompt tokens read from a cache, out of `input`, all prompt tokens of the answers. */
  read: number
  input: number
  /** Answers that sent again, without the cache, a prompt the previous answer had cached. */
  lost: number
  byCause: Record<CacheLossCause, number>
  /** The prompt tokens those answers sent without the cache. */
  tokens: number
  /** What those answers cost above reading from the cache. Null when a price is unknown. */
  extraCost: number | null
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
  /** The part of `cost` that paid for output, reasoning included. */
  outputCost: number
  /**
   * Reasoning tokens, and the output of the answers that reported them, so the share stays honest
   * when some providers (Anthropic) don't split reasoning from the rest of the output.
   */
  reasoning: { tokens: number; output: number }
  cache: CacheSummary
}

const DECISIONS: ToolDecision[] = ['auto', 'approved', 'approved-always', 'denied', 'blocked', 'invalid']
/** What a run sends ahead of the conversation, as far as its log says. Undefined when not logged. */
interface RunSetup {
  tools?: string
  effort?: Effort | null
}
/** The prompt an answer was given, which the next answer repeats as its prefix. */
interface SentPrompt {
  model: ModelRef
  at: number
  input: number
  run: RunSetup
}
/** Providers skip caching below about this many prompt tokens, so smaller prompts say nothing. */
const MIN_CACHEABLE_TOKENS = 1024

/** True only when both runs logged the value and it differs. */
const changed = <T>(before: T | undefined, after: T | undefined): boolean => before !== undefined && after !== undefined && before !== after

/** What the log says in numbers: runs, tool decisions, files touched, and tokens and cost by model. */
export function summarizeActivity(entries: ActivityEntry[], models: ModelInfo[]): ActivitySummary {
  const prices = new Map(models.map((model) => [modelKey(model), model.pricing]))
  const byDecision = Object.fromEntries(DECISIONS.map((decision) => [decision, 0])) as Record<ToolDecision, number>
  const byTool = new Map<string, number>()
  const byModel = new Map<string, ModelActivity>()
  const touched = new Set<string>()
  const summary: ActivitySummary = {
    runs: 0, turns: 0, compactions: 0, cost: 0, costComplete: true, outputCost: 0, reasoning: { tokens: 0, output: 0 },
    tools: { total: 0, errors: 0, byDecision, byTool: [] }, files: { changed: 0, reverted: 0 }, models: [],
    cache: { read: 0, input: 0, lost: 0, byCause: { model: 0, compact: 0, pause: 0, tools: 0, effort: 0, other: 0 }, tokens: 0, extraCost: 0 }
  }

  const count = (model: ModelRef, usage: Usage | undefined, isTurn: boolean): void => {
    const key = modelKey(model)
    const row = byModel.get(key) ?? { model, turns: 0, input: 0, output: 0, cached: 0, cost: 0 }
    if (isTurn) row.turns++
    if (usage) {
      row.input += usage.input
      row.output += usage.output
      row.cached += usage.cached ?? 0
      if (usage.reasoning !== undefined) {
        summary.reasoning.tokens += usage.reasoning
        summary.reasoning.output += usage.output
      }
      const price = prices.get(key)
      if (price && row.cost !== null) {
        row.cost += usageCost(usage, price)
        summary.outputCost += (usage.output * effectivePrice(price, usage.input).output) / 1_000_000
      } else row.cost = null
    }
    byModel.set(key, row)
  }

  // Only a model that showed it caches (some answer read or wrote its cache) can lose a cache.
  const caching = new Set(entries.flatMap((entry) => (entry.type === 'turn' && (entry.usage?.cached || entry.usage?.cacheWrite) ? [modelKey(entry.model)] : [])))
  let previous: SentPrompt | null = null
  let compactedSince = false
  let run: RunSetup = {}

  /** The likeliest reason, from the most certain: what the log shows changed, then the time gone by. */
  const lossCause = (before: SentPrompt, model: ModelRef, at: number): CacheLossCause => {
    if (modelKey(before.model) !== modelKey(model)) return 'model'
    if (compactedSince) return 'compact'
    if (changed(before.run.tools, run.tools)) return 'tools'
    if (changed(before.run.effort, run.effort)) return 'effort'
    if (at - before.at > cacheLifeMs(model)) return 'pause'
    return 'other'
  }

  const checkCache = (model: ModelRef, at: number, usage: Usage): void => {
    const { cache } = summary
    const cached = usage.cached ?? 0
    cache.input += usage.input
    cache.read += cached
    const key = modelKey(model)
    if (!previous || !caching.has(key)) return
    // The part of this prompt that the previous answer already sent: what a working cache holds.
    const expected = Math.min(previous.input, usage.input)
    if (expected < MIN_CACHEABLE_TOKENS || cached >= expected / 2) return
    const cause = lossCause(previous, model, at)
    const missed = expected - cached
    cache.lost++
    cache.byCause[cause]++
    cache.tokens += missed
    const price = prices.get(key)
    if (!price || cache.extraCost === null) {
      cache.extraCost = null
      return
    }
    // Rebuilding writes the cache, which costs at least plain input, instead of reading it.
    const rate = effectivePrice(price, usage.input)
    const write = Math.max(rate.input, rate.cacheWrite ?? rate.input)
    cache.extraCost += (missed * (write - (rate.cacheRead ?? rate.input))) / 1_000_000
  }

  for (const entry of entries) {
    switch (entry.type) {
      case 'run':
        if (entry.phase === 'start') {
          summary.runs++
          run = { tools: entry.tools, effort: entry.effort }
        }
        break
      case 'turn':
        summary.turns++
        count(entry.model, entry.usage, true)
        if (entry.usage) {
          checkCache(entry.model, entry.at, entry.usage)
          previous = { model: entry.model, at: entry.at, input: entry.usage.input, run }
          compactedSince = false
        }
        break
      case 'compact':
        summary.compactions++
        count(entry.model, entry.usage, false)
        compactedSince = true
        break
      case 'tool':
        summary.tools.total++
        byDecision[entry.decision]++
        // A refusal or a block is an error result too, but it already has its own count.
        if (entry.isError && (entry.decision === 'auto' || entry.decision === 'approved' || entry.decision === 'approved-always')) summary.tools.errors++
        byTool.set(entry.tool, (byTool.get(entry.tool) ?? 0) + 1)
        break
      case 'change':
        touched.add(entry.path)
        break
      case 'revert':
        if (entry.status === 'restored' || entry.status === 'removed') summary.files.reverted++
        break
    }
  }
  summary.files.changed = touched.size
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

export const CACHE_CAUSE_LABELS: Record<CacheLossCause, string> = {
  model: 'troca de modelo',
  compact: 'compactação',
  pause: 'pausa mais longa que o cache dura (5 min, ou 30 min na OpenAI)',
  tools: 'ferramentas que mudaram (um servidor MCP conectou ou caiu, ou o app foi atualizado)',
  effort: 'força do modelo alterada',
  other: 'outro motivo (o provedor descartou o cache)'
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
  for (const key of ['path', 'command', 'pattern', 'url', 'name']) {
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
    case 'run': {
      if (entry.phase === 'start') return null
      const detail = `${Math.round(entry.durationMs / 1000)}s`
      // Ended well, but with work left: the step limit stopped it before the model finished.
      if (entry.outcome === 'completed' && entry.stop === 'step-limit') return { at: entry.at, tone: 'warn', label: 'Execução parou no limite de passos', detail, attention: false }
      return { at: entry.at, tone: entry.outcome === 'completed' ? 'ok' : entry.outcome === 'error' ? 'bad' : 'warn', label: `Execução ${OUTCOME_LABELS[entry.outcome]}`, detail, attention: entry.outcome === 'error' }
    }
    case 'revert':
      return { at: entry.at, tone: entry.status === 'restored' || entry.status === 'removed' ? 'ok' : 'warn', label: 'Desfeito', detail: `${entry.path} (${REVERT_LABELS[entry.status] ?? entry.status})`, attention: false }
    case 'compact':
      return { at: entry.at, tone: 'neutral', label: 'Conversa compactada', detail: `${entry.summarized} mensagens resumidas`, attention: false }
    case 'check':
      return { at: entry.at, tone: entry.passed ? 'ok' : 'warn', label: entry.passed ? 'Verificação passou' : 'Verificação falhou', detail: clip(entry.command), attention: !entry.passed }
    case 'skill':
      return { at: entry.at, tone: 'neutral', label: 'Skill enviada pelo menu /', detail: clip(entry.name), attention: false }
    default:
      return null
  }
}
