import { createHash } from 'node:crypto'
import Ajv, { type ValidateFunction } from 'ajv'
import {
  type ApprovalDecision,
  type ApprovalRequest,
  type AttachmentPart,
  type Effort,
  type Message,
  type ModelInfo,
  type ModelRef,
  type OutgoingAttachment,
  type Part,
  type PermissionMode,
  type PlanItem,
  type Risk,
  type Question,
  type QuestionAnswer,
  type QuestionRequest,
  type SendRequest,
  type TextPart,
  type Thread,
  type ToolCallPart,
  type ToolResultPart,
  type UniEvent
} from '../../shared/types'
import { flattenHistory, newId, textOf, toolCallsOf } from '../providers/history'
import { AbortedError, ProviderError, type ProviderAdapter, type ToolSpec } from '../providers/types'
import { ASK_TOOL, permissionFor, PLAN_TOOL, SKILL_TOOL, type FileChange, type Tool, type ToolResult } from '../tools/types'
import { APP_READ_TOOLS } from '../tools/app-tools'
import { GITHUB_READ_TOOLS } from '../tools/github-tools'
import { inputForLog, type ActivityInput, type ToolDecision } from '../activity'
import { buildSystemPrompt, MAX_INSTRUCTION_CHARS, skillInvocationText } from './context'
import { invokedSkill, skillInstructions, withArguments, type Skill } from '../skills'
import { usableSkill } from '../../shared/skills'
import { chooseCut, compactionOf } from '../../shared/compaction'
import { COMPACTION_SYSTEM, compactionRequestText, estimateContextAfter, transcriptOf, viewOf } from './compaction'

const MAX_AGENT_STEPS = 40
/** How many blocks of MAX_AGENT_STEPS one run may use when every last tool batch succeeded. */
const MAX_STEP_SEGMENTS = 3

/** Below this, repeating a read costs less than the note that replaces it. */
const MIN_REPEATED_READ_CHARS = 1500

/**
 * A read_file whose result is byte-for-byte what the model already has in view gets a short note
 * instead of the same text again. Checked against viewOf, so after a compaction the content
 * is sent again. Only the saved result changes; earlier messages are never touched.
 */
export function withoutRepeatedRead(thread: Thread, call: ToolCallPart, result: ToolResultPart): ToolResultPart {
  if (call.name !== 'read_file' || result.isError || result.images?.length || typeof result.content !== 'string' || result.content.length < MIN_REPEATED_READ_CHARS) return result
  const wanted = String((call.input as { path?: unknown } | undefined)?.path ?? '')
  const paths = new Map<string, string>()
  for (const message of viewOf(thread)) {
    for (const part of message.parts) {
      if (part.type === 'tool_call' && part.name === 'read_file') paths.set(part.id, String((part.input as { path?: unknown } | undefined)?.path ?? ''))
      if (part.type === 'tool_result' && part.name === 'read_file' && !part.isError && paths.get(part.callId) === wanted && part.content === result.content) {
        return { ...result, content: `[Claudio: ${wanted} is identical to your earlier read of it, which is still above in this conversation. The repeated text was left out to save tokens.]` }
      }
    }
  }
  return result
}

/** True when the newest messages are tool results and none of them failed. */
export function lastBatchSucceeded(thread: Thread): boolean {
  const last = thread.messages[thread.messages.length - 1]
  if (!last || last.role !== 'tool') return false
  return !last.parts.some((part) => part.type === 'tool_result' && part.isError)
}

/** What may run in the Plan and read-only modes: nothing that changes files, runs commands or reaches out. */
const READ_ONLY_TOOLS = ['read_file', 'list_dir', 'search', PLAN_TOOL, ASK_TOOL, SKILL_TOOL, ...APP_READ_TOOLS, ...GITHUB_READ_TOOLS]
const TITLE_LENGTH = 60
const COMPACT_RESPONSE_CONTEXT =
  '\n[Claudio mode: Compact response. Answer like a terse technical agent: no greetings, no courtesy, no obvious narration, no recap unless needed. Prefer bullets and short sentences. Preserve code, commands, API names, file paths and error messages exactly.]'

export interface RunnerDeps {
  resolveModel(ref: ModelRef): Promise<{ adapter: ProviderAdapter; info: ModelInfo }>
  toolsFor(workspace: string | null): Tool[]
  /**
   * Resolves once tools still being set up (MCP servers connecting) are in `toolsFor`, or after a
   * limit. A run sent before that goes without them, and the next one, with them, changes the
   * cached prefix and writes the whole prompt again.
   */
  toolsReady?(signal: AbortSignal): Promise<void>
  memory(): string
  /**
   * The skills found for the project and the person's folders, read at the first message (for the
   * index frozen in the system prompt) and when a message starts with /name.
   */
  skills?(workspace: string | null): Promise<Skill[]>
  emit(event: UniEvent): void
  save(thread: Thread): Promise<void>
  requestApproval(threadId: string, request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalDecision>
  /** Shows the questions and waits. Null when the person skips them or the run stops. */
  askUser?(threadId: string, request: QuestionRequest, signal: AbortSignal): Promise<QuestionAnswer[] | null>
  saveAttachments?(attachments: OutgoingAttachment[]): Promise<AttachmentPart[]>
  loadAttachments?(messages: Message[], model: ModelInfo): Promise<Message[]>
  /** Called after each answer, so time estimates come from how this model really performs here. */
  recordSpeed?(ref: ModelRef, firstTokenMs: number, generatingMs: number, outputTokens: number): void
  /** Appends a decision to the conversation's activity log. Must not throw. */
  activity?(threadId: string, entry: ActivityInput): void
  /**
   * The command this project runs after the agent edits files, if the person set one, and how to
   * run it. Its failures go back to the model to fix. Typed in by the person, so it runs without asking.
   */
  projectCheck?(workspace: string): string | undefined
  runCheck?(command: string, workspace: string, signal: AbortSignal): Promise<{ content: string; isError?: boolean }>
  /** How long a model may stay silent before its turn is given up. Defaults to STREAM_IDLE_MS. */
  streamIdleMs?: number
}

/**
 * Silence allowed from the model's server, counted from the request and reset by anything it sends.
 * Generous on purpose: a local model reading a long prompt, or a reasoning model thinking without a
 * summary, can go minutes without sending anything and still be working.
 */
export const STREAM_IDLE_MS = 5 * 60_000

/** Fix-and-check rounds per run: enough for a model to fix what it broke, not enough to loop. */
export const MAX_CHECK_ROUNDS = 2

/** From this many failures with the same error in one run, the result tells the model to change course. */
export const REPEATED_ERROR_LIMIT = 3

/**
 * What stays the same when a model retries the same broken approach: the tool and the error's own
 * lines, without the echoed command, positions and numbers, which change from one try to the next.
 */
export function errorSignature(tool: string, content: string): string {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^(\+|No linha:|At line:|CategoryInfo|FullyQualifiedErrorId|C[óo]digo de sa[íi]da|Exit code)/i.test(line))
  return `${tool}\n${lines.slice(0, 2).join('\n').replace(/\d+/g, '#').slice(0, 300)}`
}

/** Added to a tool result whose error the model already hit REPEATED_ERROR_LIMIT - 1 times in this run. */
export function repeatedErrorNote(times: number): string {
  return `\n\n[Claudio: this same error has now come back ${times} times in this run. Repeating the approach that causes it won't work. Read the error, then do something different (another tool, another command, or the code in a file you run) or ask the user with ask_user.]`
}

/**
 * A short hash of the tool definitions a run sends. They sit in the cached prefix, so the activity
 * log keeps it per run and a change explains a lost cache (summarizeActivity).
 */
export function toolsFingerprint(tools: ToolSpec[]): string {
  const definitions = tools.map(({ name, description, schema }) => [name, description, schema])
  return createHash('sha256').update(JSON.stringify(definitions)).digest('hex').slice(0, 12)
}

/** What the model reads after a failed check. In English, like every instruction to models. */
export function checkFeedback(command: string, output: string, round: number): string {
  return `[Claudio: the project check \`${command}\` failed after your edits (attempt ${round} of ${MAX_CHECK_ROUNDS}). Fix the problems below that your changes caused, then finish. If a problem was already there before your changes or cannot be fixed here, say so instead of working around it.]\n\n${output}`
}

/** What an approval or a block decided about one call, filled in as the call moves through the checks. */
interface CallTrace {
  decision: ToolDecision
  risk?: Risk
  changes?: FileChange[]
}

interface TurnOptions {
  info: ModelInfo
  adapter: ProviderAdapter
  system: string
  messages: Message[]
  tools: Tool[]
  replayRaw: boolean
  threadId: string
  effort?: Effort | null
  signal: AbortSignal
}

const validator = new Ajv({ strict: false, allErrors: true, validateFormats: false })
const validators = new WeakMap<object, ValidateFunction | null>()

/** Models can emit malformed arguments, and a truncated object can still parse, so input is checked before anything runs. */
function inputProblem(tool: Tool, input: unknown): string | null {
  let validate = validators.get(tool.schema)
  if (validate === undefined) {
    try {
      validate = validator.compile(tool.schema)
    } catch {
      validate = null
    }
    validators.set(tool.schema, validate)
  }
  if (!validate || validate(input)) return null
  return validator.errorsText(validate.errors, { dataVar: 'input' })
}

/**
 * Some models send an array or object argument as a JSON string (`"questions": "[{…}]"`).
 * Where the schema asks for that type, the string is parsed back. Only used when the input as
 * sent fails validation, and only kept when the result passes.
 */
export function unstringifyArguments(schema: unknown, value: unknown): unknown {
  if (!schema || typeof schema !== 'object') return value
  const { type, properties, items } = schema as { type?: unknown; properties?: Record<string, unknown>; items?: unknown }
  const wants = (name: string): boolean => type === name || (Array.isArray(type) && type.includes(name))
  if (typeof value === 'string' && (wants('array') || wants('object')) && !wants('string')) {
    try {
      const parsed: unknown = JSON.parse(value)
      if (Array.isArray(parsed) ? wants('array') : parsed !== null && typeof parsed === 'object' && wants('object')) value = parsed
    } catch {
      return value
    }
  }
  if (Array.isArray(value)) return items ? value.map((item) => unstringifyArguments(items, item)) : value
  if (value && typeof value === 'object' && properties) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, Object.hasOwn(properties, key) ? unstringifyArguments(properties[key], entry) : entry])
    )
  }
  return value
}

const MAX_OWN_WORDS = 2000
const TOOL_OUTPUT_FLUSH_MS = 120

/** The answers as plain text, which every model reads the same way. */
export function describeAnswers(questions: Question[], answers: QuestionAnswer[]): string {
  return questions
    .map((question, index) => {
      const answer = answers[index]
      const parts = (answer?.chosen ?? []).map(String)
      const own = answer?.other?.trim().slice(0, MAX_OWN_WORDS)
      if (own) parts.push(`nas palavras do usuário: ${own}`)
      return `${question.question}\nResposta: ${parts.length > 0 ? parts.join('; ') : 'sem resposta'}`
    })
    .join('\n\n')
}

function sameModelId(requested: string, served: string): boolean {
  // Providers may answer an alias with a dated snapshot of the same model.
  return served === requested || served.startsWith(`${requested}-`) || requested.startsWith(`${served}-`)
}

export class Runner {
  private active = new Map<string, AbortController>()

  constructor(private deps: RunnerDeps) {}

  get hasActiveRuns(): boolean { return this.active.size > 0 }

  get runningIds(): string[] { return [...this.active.keys()] }

  isRunning(threadId: string): boolean {
    return this.active.has(threadId)
  }

  stop(threadId: string): void {
    this.active.get(threadId)?.abort()
  }

  stopAll(): void {
    for (const controller of this.active.values()) controller.abort()
  }

  async send(thread: Thread, request: SendRequest): Promise<void> {
    if (this.active.has(thread.id)) throw new Error('Esta conversa já está em andamento.')
    const controller = new AbortController()
    this.active.set(thread.id, controller)
    const { deps } = this
    const runStartedAt = Date.now()
    const firstNewMessage = thread.messages.length
    let failed = false
    delete thread.lastRun
    deps.emit({ type: 'run', threadId: thread.id, running: true })
    try {
      const text = request.text.trim()
      const attachments = request.attachments?.length && deps.saveAttachments ? await deps.saveAttachments(request.attachments) : []
      // Read once for this message: the index of the first one, and the skill a /name runs.
      const skills: Skill[] = thread.system === null || text.startsWith('/')
        ? await Promise.resolve(deps.skills?.(thread.workspace) ?? []).catch(() => [])
        : []
      const skillPart = await this.skillPart(thread.id, skills, text)
      if (text || attachments.length > 0) {
        if (thread.messages.length === 0) {
          const title = text || attachments.map((part) => part.name).join(', ')
          thread.title = title.replace(/\s+/g, ' ').slice(0, TITLE_LENGTH)
        }
        thread.plan = []
        thread.messages.push({
          id: newId('m_'),
          role: 'user',
          // Files first: models read better with what they refer to already in view.
          parts: [
            ...attachments,
            ...(text ? [{ type: 'text' as const, text }] : []),
            ...(skillPart ? [skillPart.part] : []),
            ...(request.compactResponse ? [{ type: 'text' as const, appContext: 'compact' as const, text: COMPACT_RESPONSE_CONTEXT }] : []),
            ...(request.permissionMode === 'plan' ? [{ type: 'text' as const, appContext: 'plan' as const, text: '\n[Claudio mode: Plan. Investigate using read-only tools and present your proposed plan as your final answer. Do not edit files, run commands, or use external tools. The app will ask the user to approve the plan before execution. Do not request approval through ask_user.]' }] : [])
          ],
          createdAt: Date.now()
        })
        if (skillPart) deps.activity?.(thread.id, { type: 'skill', name: skillPart.skill.name, source: skillPart.skill.source })
      } else if (thread.messages.at(-1)?.role === 'assistant' && !thread.messages.at(-1)?.excluded) {
        return
      }
      if (thread.system === null) {
        const indexed = skills.filter((skill) => usableSkill(skill) && skill.modelInvocable)
        const { system, files, clipped, skills: listed, skillsClipped } = await buildSystemPrompt(thread.workspace, deps.memory(), indexed)
        thread.system = system
        thread.contextFiles = files
        thread.skills = listed
        if (clipped.length > 0) {
          const verb = clipped.length > 1 ? 'passam' : 'passa'
          deps.emit({ type: 'notice', threadId: thread.id, text: `${clipped.join(' e ')} ${verb} de ${MAX_INSTRUCTION_CHARS / 1000} mil caracteres: o fim não vai para os modelos nesta conversa.` })
        }
        if (skillsClipped) {
          const left = indexed.length - listed.length
          deps.emit({ type: 'notice', threadId: thread.id, text: left > 0
            ? `Há skills demais para o índice: ${left} ficaram de fora nesta conversa, mas continuam no menu /.`
            : 'Há skills demais para o índice: só os nomes foram enviados aos modelos nesta conversa.' })
        }
      }
      thread.model = request.model
      this.publish(thread)
      await deps.save(thread)
      if (request.note) deps.emit({ type: 'notice', threadId: thread.id, text: request.note })

      // Sorted and read once per run, after MCP servers settle: the same list in the same order keeps the cache.
      await deps.toolsReady?.(controller.signal)
      const tools = [...deps.toolsFor(thread.workspace)].sort((a, b) => a.name.localeCompare(b.name))
      deps.activity?.(thread.id, {
        type: 'run', phase: 'start', model: request.model, mode: request.permissionMode,
        tools: toolsFingerprint(tools), effort: request.effort ?? null
      })
      await this.runAgent(thread, request.model, request.permissionMode, request.effort, tools, controller.signal)
    } catch (error) {
      if (!(error instanceof AbortedError) && !controller.signal.aborted) {
        failed = true
        deps.emit({ type: 'error', threadId: thread.id, text: (error as Error).message })
      }
    } finally {
      const assistantIds = thread.messages.slice(firstNewMessage).filter((message) => message.role === 'assistant').map((message) => message.id)
      if (assistantIds.length) (thread.runs ??= []).push({ assistantIds, durationMs: Math.max(0, Date.now() - runStartedAt) })
      thread.lastRun = controller.signal.aborted ? 'aborted' : failed ? 'error' : 'completed'
      if (thread.messages.length > firstNewMessage || failed) deps.activity?.(thread.id, { type: 'run', phase: 'end', outcome: thread.lastRun, durationMs: Math.max(0, Date.now() - runStartedAt) })
      thread.updatedAt = Date.now()
      this.publish(thread)
      await deps.save(thread).catch(() => undefined)
      this.active.delete(thread.id)
      deps.emit({ type: 'run', threadId: thread.id, running: false, outcome: thread.lastRun })
    }
  }

  /**
   * Replaces the older part of the conversation with a summary, in what models receive. Nothing
   * is removed from the thread. It holds the same lock as a run, so the two never overlap.
   */
  async compact(thread: Thread, ref: ModelRef): Promise<void> {
    if (this.active.has(thread.id)) throw new Error('Esta conversa está em andamento. Pare a execução antes de compactar.')
    const cut = chooseCut(thread)
    if ('reason' in cut) throw new Error(cut.reason)
    const controller = new AbortController()
    this.active.set(thread.id, controller)
    const { deps } = this
    deps.emit({ type: 'run', threadId: thread.id, running: true })
    try {
      const { adapter, info } = await deps.resolveModel(ref)
      const previous = compactionOf(thread)
      const segment = thread.messages.slice(previous?.upTo ?? 0, cut.upTo)
      const request: Message = { id: newId('m_'), role: 'user', createdAt: Date.now(), parts: [{ type: 'text', text: compactionRequestText(segment, previous?.summary ?? null, info) }] }
      const result = await adapter.stream({ model: info, system: COMPACTION_SYSTEM, messages: [request], tools: [], replayRaw: false, effort: null, signal: controller.signal }, () => undefined)
      if (controller.signal.aborted) return
      const summary = textOf(result.parts).trim()
      if (result.stop === 'refusal') throw new Error(`${info.label} recusou resumir esta conversa. Tente com outro modelo.`)
      if (!summary) throw new Error(`${info.label} não devolveu um resumo. Tente com outro modelo.`)
      if (summary.length >= transcriptOf(segment).length) throw new Error('O resumo não ficou menor que o trecho original, então nada foi alterado.')
      const now = Date.now()
      ;(thread.compactions ??= []).push({
        upTo: cut.upTo, summary, createdAt: now, messageCount: thread.messages.length, model: ref, usage: result.usage,
        contextAfter: estimateContextAfter(thread, cut.upTo, summary)
      })
      thread.updatedAt = now
      this.publish(thread)
      await deps.save(thread)
      deps.activity?.(thread.id, { type: 'compact', upTo: cut.upTo, summarized: cut.upTo - (previous?.upTo ?? 0), model: ref, usage: result.usage })
    } catch (error) {
      if (error instanceof AbortedError || controller.signal.aborted) return
      throw error
    } finally {
      this.active.delete(thread.id)
      deps.emit({ type: 'run', threadId: thread.id, running: false })
    }
  }

  private publish(thread: Thread): void {
    this.deps.emit({ type: 'thread', thread })
  }

  /**
   * The instructions of the skill a message runs with /name, as a part of that message. They are
   * written into the history once, so every later model gets the same bytes. Null when the message
   * names no skill the person can run.
   */
  private async skillPart(threadId: string, skills: Skill[], text: string): Promise<{ part: TextPart; skill: Skill } | null> {
    const invoked = invokedSkill(skills, text)
    if (!invoked) return null
    const { skill, args } = invoked
    try {
      const body = withArguments(await skillInstructions(skill), args)
      return { skill, part: { type: 'text', appContext: 'skill', skill: skill.name, text: skillInvocationText(skill.name, skill.dir, body) } }
    } catch {
      this.deps.emit({ type: 'notice', threadId, text: `Não foi possível ler a skill ${skill.name}, então a mensagem foi sem ela.` })
      return null
    }
  }

  /** Streams one model turn. If the model turns out not to accept tools, reruns without them. */
  private async streamTurn(options: TurnOptions): Promise<{ parts: Part[]; result?: Awaited<ReturnType<ProviderAdapter['stream']>>; toolsDropped: boolean; stalled?: boolean }> {
    const { info, adapter, system, tools, threadId, signal } = options
    let { messages, replayRaw, effort } = options
    let toolList = tools
    let toolsDropped = false
    for (;;) {
      let partialText = ''
      let partialReasoning = ''
      const startedAt = Date.now()
      let firstTokenAt: number | null = null
      // A server that stops sending without closing the connection would otherwise hold the run forever.
      const turn = new AbortController()
      const forwardAbort = (): void => turn.abort()
      signal.addEventListener('abort', forwardAbort, { once: true })
      let stalled = false
      let idleTimer: NodeJS.Timeout | undefined
      const stillAlive = (): void => {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          stalled = true
          turn.abort()
        }, this.deps.streamIdleMs ?? STREAM_IDLE_MS)
      }
      try {
        if (signal.aborted) throw new AbortedError()
        const loaded = this.deps.loadAttachments ? await this.deps.loadAttachments(messages, info) : messages
        if (signal.aborted) throw new AbortedError()
        stillAlive()
        const result = await adapter.stream(
          {
            model: info,
            system,
            messages: loaded,
            tools: toolList.map(({ name, description, schema }) => ({ name, description, schema })),
            replayRaw,
            effort,
            signal: turn.signal
          },
          (event) => {
            stillAlive()
            if (event.type === 'alive') return
            if (event.type === 'text' || event.type === 'reasoning') {
              firstTokenAt ??= Date.now()
              if (event.type === 'text') partialText += event.text
              else partialReasoning += event.text
              this.deps.emit({ type: 'delta', threadId, kind: event.type, text: event.text })
            } else if (event.type === 'reset') {
              partialText = ''
              partialReasoning = ''
              this.deps.emit({ type: 'reset', threadId })
            } else {
              this.deps.emit({ type: 'notice', threadId, text: event.text })
            }
          }
        )
        if (firstTokenAt !== null && result.usage?.output) {
          this.deps.recordSpeed?.(info, firstTokenAt - startedAt, Date.now() - firstTokenAt, result.usage.output)
        }
        return { parts: result.parts, result, toolsDropped }
      } catch (error) {
        if (error instanceof AbortedError || turn.signal.aborted) {
          const parts: Part[] = []
          if (partialReasoning) parts.push({ type: 'reasoning', text: partialReasoning })
          if (partialText) parts.push({ type: 'text', text: partialText })
          return { parts, toolsDropped, stalled: stalled && !signal.aborted }
        }
        if (error instanceof ProviderError && error.toolsUnsupported && toolList.length > 0) {
          toolList = []
          toolsDropped = true
          messages = flattenHistory(messages)
          replayRaw = false
          this.deps.emit({ type: 'reset', threadId })
          this.deps.emit({ type: 'notice', threadId, text: `${info.label} não aceita ferramentas. Seguiu só com texto.` })
          continue
        }
        // Catalog data can be wrong about a model: the turn still matters more than the setting.
        if (error instanceof ProviderError && error.effortUnsupported && effort !== null) {
          effort = null
          this.deps.emit({ type: 'reset', threadId })
          this.deps.emit({ type: 'notice', threadId, text: `${info.label} não aceita ajuste de força. Seguiu com o padrão dele.` })
          continue
        }
        throw error
      } finally {
        clearTimeout(idleTimer)
        signal.removeEventListener('abort', forwardAbort)
      }
    }
  }

  private assistantMessage(
    outcome: Awaited<ReturnType<Runner['streamTurn']>>,
    ref: ModelRef,
    threadId: string,
    keepRaw: boolean
  ): Message {
    const { parts, result } = outcome
    let author = ref
    if (result?.servedModel && !sameModelId(ref.id, result.servedModel)) {
      author = { provider: ref.provider, id: result.servedModel }
      this.deps.emit({ type: 'notice', threadId, text: `Esta resposta foi escrita por ${result.servedModel}.` })
    }
    const refused = result?.stop === 'refusal'
    return {
      id: newId('m_'),
      role: 'assistant',
      parts,
      createdAt: Date.now(),
      model: author,
      usage: result?.usage,
      stop: result?.stop ?? 'aborted',
      ...(result?.raw && keepRaw && !refused ? { raw: { provider: ref.provider, model: ref.id, data: result.raw } } : {}),
      ...(refused ? { excluded: true } : {})
    }
  }

  private async runAgent(thread: Thread, ref: ModelRef, mode: PermissionMode, effort: Effort | null | undefined, tools: Tool[], signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    const { adapter, info } = await this.deps.resolveModel(ref)
    if (signal.aborted) return
    let turnTools = tools
    // Files changed since the last check (or since the run began), and fix rounds used.
    let edited = false
    let checkRounds = 0
    // How many times each tool error came back in this run.
    const errors = new Map<string, number>()

    let stepLimit = MAX_AGENT_STEPS
    for (let step = 0; ; step++) {
      if (step >= stepLimit) {
        // A run that is still working cleanly keeps going; one that just failed, or has used its
        // extensions, stops and waits for the person.
        if (stepLimit >= MAX_AGENT_STEPS * MAX_STEP_SEGMENTS || !lastBatchSucceeded(thread)) break
        stepLimit += MAX_AGENT_STEPS
        this.deps.emit({ type: 'notice', threadId: thread.id, text: `Passo ${step}: o trabalho segue sem erros, então continuo sozinho.` })
      }
      const outcome = await this.streamTurn({
        info,
        adapter,
        system: thread.system!,
        messages: viewOf(thread),
        tools: turnTools,
        replayRaw: true,
        threadId: thread.id,
        effort: effort ?? undefined,
        signal
      })
      if (outcome.toolsDropped) turnTools = []

      if (outcome.stalled) {
        if (outcome.parts.length > 0) {
          thread.messages.push(this.assistantMessage(outcome, ref, thread.id, false))
          this.publish(thread)
          await this.deps.save(thread)
        }
        const minutes = Math.round((this.deps.streamIdleMs ?? STREAM_IDLE_MS) / 60_000)
        throw new ProviderError(`${info.label} ficou ${minutes > 0 ? `${minutes} min` : 'tempo demais'} sem enviar nada e a execução foi interrompida. Peça para continuar ou troque de modelo.`)
      }

      const { result } = outcome
      if (outcome.parts.length === 0) {
        if (result) this.deps.emit({ type: 'notice', threadId: thread.id, text: `${info.label} não devolveu conteúdo.` })
        if (result?.stop !== 'refusal') return
      }
      const message = this.assistantMessage(outcome, ref, thread.id, !outcome.toolsDropped)
      thread.messages.push(message)
      this.deps.activity?.(thread.id, { type: 'turn', model: message.model ?? ref, usage: message.usage, stop: message.stop })
      this.publish(thread)
      await this.deps.save(thread)

      if (!result) return // Interrupted while streaming.
      if (result.stop === 'refusal') {
        this.deps.emit({ type: 'notice', threadId: thread.id, text: `${info.label} recusou este pedido. Você pode tentar com outro modelo.` })
        return
      }

      const calls = toolCallsOf(message)
      if (mode === 'plan' && calls.length === 0 && result.stop !== 'length') {
        const planText = message.parts.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n').trim()
        if (!planText || signal.aborted) return
        const decision = await this.deps.requestApproval(thread.id, {
          id: newId('a_'), callId: message.id, tool: 'approve_plan', risk: 'write',
          preview: { kind: 'plan', text: planText }
        }, signal)
        if (signal.aborted) return
        const approved = decision === 'allow' || decision === 'allow-always'
        thread.messages.push({
          id: newId('m_'), role: 'user', createdAt: Date.now(),
          parts: [{ type: 'text', text: approved
            ? 'Plano aprovado. Execute o plano apresentado. Edições comuns estão autorizadas; comandos, acesso externo e arquivos sensíveis ainda exigem confirmação.'
            : 'Plano não aprovado. Não execute alterações.' }]
        })
        this.publish(thread)
        await this.deps.save(thread)
        if (!approved) return
        mode = 'auto'
        continue
      }
      if (calls.length === 0) {
        if (result.stop === 'length') {
          this.deps.emit({ type: 'notice', threadId: thread.id, text: 'A resposta foi cortada pelo limite de tamanho. Peça para continuar.' })
          return
        }
        // The model thinks it is done. If it changed files, the project's own check decides.
        if (edited && mode !== 'plan' && mode !== 'read-only' && (await this.checkProject(thread, checkRounds, signal))) {
          edited = false
          checkRounds++
          continue
        }
        return
      }
      if (result.stop === 'length') {
        // A truncated tool call can still parse into a valid-looking object: never run it.
        this.appendResults(thread, calls.map((call) => this.errorResult(call, 'Resposta cortada pelo limite de tamanho; a chamada não foi executada.')))
        this.deps.emit({ type: 'notice', threadId: thread.id, text: 'A resposta foi cortada antes de terminar a chamada de ferramenta. Peça para continuar.' })
        await this.deps.save(thread)
        return
      }

      if ((await this.executeCalls(thread, calls, turnTools, mode, signal, errors)) > 0) edited = true
      await this.deps.save(thread)
      if (signal.aborted) return
    }
    this.deps.emit({ type: 'notice', threadId: thread.id, text: `Parei após ${stepLimit} passos seguidos. Peça para continuar se fizer sentido.` })
  }

  private errorResult(call: ToolCallPart, content: string): ToolResultPart {
    return { type: 'tool_result', callId: call.id, name: call.name, content, isError: true }
  }

  private appendResults(thread: Thread, parts: ToolResultPart[]): void {
    thread.messages.push({ id: newId('m_'), role: 'tool', parts, createdAt: Date.now() })
    this.publish(thread)
  }

  /**
   * Runs the project's check after the agent edited files. True when it failed and the model got
   * the output to fix (the caller continues the run); false when it passed, isn't set, or rounds ran out.
   */
  private async checkProject(thread: Thread, roundsUsed: number, signal: AbortSignal): Promise<boolean> {
    const { deps } = this
    const command = thread.workspace ? deps.projectCheck?.(thread.workspace)?.trim() : undefined
    if (!command || !deps.runCheck || signal.aborted) return false
    deps.emit({ type: 'notice', threadId: thread.id, text: `Verificando o projeto: ${command}` })
    const startedAt = Date.now()
    const outcome = await deps.runCheck(command, thread.workspace!, signal).catch((error: Error) => ({ content: error.message, isError: true }))
    if (signal.aborted) return false
    const failed = outcome.isError === true
    deps.activity?.(thread.id, { type: 'check', command, passed: !failed, round: roundsUsed + 1, durationMs: Math.max(0, Date.now() - startedAt) })
    if (!failed) {
      deps.emit({ type: 'notice', threadId: thread.id, text: `A verificação do projeto passou: ${command}` })
      return false
    }
    if (roundsUsed >= MAX_CHECK_ROUNDS) {
      deps.emit({ type: 'notice', threadId: thread.id, text: `A verificação do projeto ainda falha depois de ${MAX_CHECK_ROUNDS} correções: ${command}. Veja a saída e decida como seguir.` })
      return false
    }
    thread.messages.push({
      id: newId('m_'), role: 'user', createdAt: Date.now(),
      parts: [{ type: 'text', appContext: 'check', text: checkFeedback(command, outcome.content, roundsUsed + 1) }]
    })
    this.publish(thread)
    await deps.save(thread)
    return true
  }

  /** Runs the calls in order and records their results. Returns how many files they changed. */
  private async executeCalls(thread: Thread, calls: ToolCallPart[], tools: Tool[], mode: PermissionMode, signal: AbortSignal, errors = new Map<string, number>()): Promise<number> {
    const message: Message = { id: newId('m_'), role: 'tool', parts: [], createdAt: Date.now() }
    thread.messages.push(message)
    let changed = 0
    for (const call of calls) {
      const trace: CallTrace = { decision: 'auto' }
      const startedAt = Date.now()
      const result = signal.aborted
        ? this.errorResult(call, 'Cancelado pelo usuário.')
        : await this.executeCall(thread, call, tools, mode, signal, trace)
      this.deps.activity?.(thread.id, {
        type: 'tool', callId: call.id, tool: call.name, risk: trace.risk,
        decision: signal.aborted && trace.decision === 'auto' && result.isError ? 'denied' : trace.decision,
        input: call.invalid === undefined ? inputForLog(trace.risk, (call.input ?? undefined) as Record<string, unknown> | undefined) : undefined,
        isError: result.isError === true, durationMs: Math.max(0, Date.now() - startedAt)
      })
      for (const change of trace.changes ?? []) this.deps.activity?.(thread.id, { type: 'change', id: newId('ch_'), callId: call.id, tool: call.name, ...change })
      changed += trace.changes?.length ?? 0
      // Refusals and cancellations are the person's answer, not an approach that fails.
      if (result.isError && !result.denied && !signal.aborted) {
        const signature = errorSignature(call.name, result.content)
        const times = (errors.get(signature) ?? 0) + 1
        errors.set(signature, times)
        if (times >= REPEATED_ERROR_LIMIT) result.content += repeatedErrorNote(times)
      }
      message.parts.push(result)
      this.publish(thread)
    }
    return changed
  }

  private async executeCall(thread: Thread, call: ToolCallPart, tools: Tool[], mode: PermissionMode, signal: AbortSignal, trace: CallTrace): Promise<ToolResultPart> {
    const checked = this.checkCall(call, tools)
    if ('error' in checked) {
      trace.decision = 'invalid'
      return this.errorResult(call, checked.error)
    }
    const { tool, input } = checked
    // Asking is itself waiting for the person, so it needs no permission, in any mode.
    if (tool.name === ASK_TOOL && this.deps.askUser) return this.ask(thread.id, call, (input as { questions: Question[] }).questions, signal)

    // Sensitive writes share a risk category with sensitive reads. Planning must
    // block the operation itself, not just rely on its risk or earlier grants.
    if ((mode === 'plan' || mode === 'read-only') && !READ_ONLY_TOOLS.includes(tool.name)) {
      trace.decision = 'blocked'
      return { ...this.errorResult(call, mode === 'plan'
        ? 'Bloqueado: apresente um plano e aguarde a aprovação antes de executar ações.'
        : 'Bloqueado: esta conversa está no modo somente leitura.'), denied: true }
    }
    const risk = tool.risk(input)
    trace.risk = risk
    const serverAllowed = tool.server !== undefined && (thread.allowedServers ?? []).includes(tool.server)
    const permission = permissionFor(risk, mode, serverAllowed || thread.allowedTools.includes(tool.name))
    if (permission === 'deny') {
      trace.decision = 'blocked'
      return { ...this.errorResult(call, mode === 'plan' ? 'Bloqueado: apresente um plano e aguarde a aprovação antes de executar ações.' : 'Bloqueado: esta conversa está no modo somente leitura.'), denied: true }
    }
    if (permission === 'ask') {
      const approval: ApprovalRequest = {
        id: newId('a_'), callId: call.id, tool: tool.name, risk, preview: tool.preview(input),
        ...(tool.server !== undefined ? { server: tool.server } : {})
      }
      const decision = await this.deps.requestApproval(thread.id, approval, signal)
      if (decision === 'deny') {
        trace.decision = 'denied'
        return { ...this.errorResult(call, signal.aborted ? 'Cancelado pelo usuário.' : 'O usuário negou esta ação.'), denied: true }
      }
      if (signal.aborted) return this.errorResult(call, 'Cancelado pelo usuário.')
      trace.decision = decision === 'allow-always' || decision === 'allow-server' ? 'approved-always' : 'approved'
      if (decision === 'allow-always') thread.allowedTools.push(tool.name)
      if (decision === 'allow-server' && tool.server !== undefined) thread.allowedServers = [...new Set([...(thread.allowedServers ?? []), tool.server])]
    }
    if (signal.aborted) return this.errorResult(call, 'Cancelado pelo usuário.')
    if (tool.name === PLAN_TOOL) thread.plan = (input as { items: PlanItem[] }).items
    return withoutRepeatedRead(thread, call, await this.run(thread.id, tool, call, input, signal, trace))
  }

  private checkCall(call: ToolCallPart, tools: Tool[]): { tool: Tool; input: Record<string, unknown> } | { error: string } {
    if (call.invalid !== undefined) return { error: `Os argumentos não eram JSON válido: ${call.invalid.slice(0, 500)}` }
    const tool = tools.find((candidate) => candidate.name === call.name)
    if (!tool) return { error: `Ferramenta indisponível: ${call.name}` }
    const input = (call.input ?? {}) as Record<string, unknown>
    const problem = inputProblem(tool, input)
    if (!problem) return { tool, input }
    // The call stays in the history as the model sent it; only what runs is repaired.
    const repaired = unstringifyArguments(tool.schema, input) as Record<string, unknown>
    if (!inputProblem(tool, repaired)) return { tool, input: repaired }
    return { error: `Argumentos inválidos: ${problem}` }
  }

  private async ask(threadId: string, call: ToolCallPart, questions: Question[], signal: AbortSignal): Promise<ToolResultPart> {
    const answers = await this.deps.askUser!(threadId, { id: newId('q_'), callId: call.id, questions }, signal)
    if (signal.aborted) return this.errorResult(call, 'Cancelado pelo usuário.')
    const content = answers ? describeAnswers(questions, answers) : 'O usuário pulou estas perguntas. Siga com o que fizer mais sentido e diga o que escolheu, ou pergunte de outro jeito.'
    return { type: 'tool_result', callId: call.id, name: call.name, content }
  }

  private async run(threadId: string, tool: Tool, call: ToolCallPart, input: Record<string, unknown>, signal: AbortSignal, trace: CallTrace): Promise<ToolResultPart> {
    // Output shown while the tool works, for the screen only. Batched: a chatty build would
    // otherwise send one event per chunk. The model still gets the compacted result below.
    let pending = ''
    let timer: NodeJS.Timeout | undefined
    const flush = (): void => {
      timer = undefined
      if (!pending) return
      this.deps.emit({ type: 'tool-output', threadId, callId: call.id, text: pending })
      pending = ''
    }
    const onOutput = (chunk: string): void => {
      pending += chunk
      timer ??= setTimeout(flush, TOOL_OUTPUT_FLUSH_MS)
    }
    this.deps.emit({ type: 'tool-start', threadId, callId: call.id })
    const output: ToolResult = await tool.run(input, signal, onOutput).catch((error: Error) => ({ content: error.message, isError: true }))
    clearTimeout(timer)
    flush()
    if (output.changes?.length) trace.changes = output.changes
    // Images go where attachments go, out of the conversation file; the result keeps their reference.
    const images = output.images?.length && this.deps.saveAttachments
      ? await this.deps.saveAttachments(output.images.map((image) => ({ name: image.name, mediaType: image.mediaType, data: image.data.toString('base64') }))).catch(() => [])
      : []
    return {
      type: 'tool_result', callId: call.id, name: call.name, content: output.content,
      ...(output.isError ? { isError: true } : {}),
      ...(images.length ? { images } : {})
    }
  }

}
