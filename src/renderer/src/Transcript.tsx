import { AlertTriangle, ArrowRight, Check, ChevronRight, CircleHelp, CircleSlash, CornerDownLeft, Eye, FilePen, FileText, Folder, KeyRound, ListChecks, Loader2, Pencil, Plug, RotateCcw, Shuffle, SquareTerminal } from 'lucide-react'
import { memo, useCallback, useContext, useEffect,useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ASK_TOOL,
  isAppMessage,
  PLAN_TOOL,
  sameModel,
  type ApprovalDecision,
  type ApprovalRequest,
  type AttachmentPart,
  type Message,
  type ModelInfo,
  type ModelRef,
  type Question,
  type QuestionAnswer,
  type QuestionRequest,
  type TextPart,
  type Thread,
  type ToolCallPart,
  type ToolResultPart
} from '../../shared/types'
import { prototypeName, prototypePath } from '../../shared/prototypes'
import { commandSteps, folderName, formatFileSize, readableOutput, modelLabel, providerLabel, remoteErrorMessage, shortToolName, toolActivity, toolSummary } from './format'
import { FileLinkContext, Markdown, RunCommandContext, type FileLinks } from './Markdown'
import { Viewer, type Viewing } from './ProjectPanel'
import { api, type LiveTurn } from './store'
import { asksYesOrNo } from './yes-no'

interface TranscriptProps {
  thread: Thread
  models: ModelInfo[]
  live: LiveTurn | undefined
  running: boolean
  approvals: ApprovalRequest[]
  questions: QuestionRequest[]
  notices: string[]
  error: string | undefined
  /** What running commands have printed so far, by call. */
  toolOutput?: Record<string, string>
  onRetry(): void
  onChangeModel(): void
  onRunCommand(command: string): Promise<void>
  /** Sends a message as if typed. Absent when the conversation can't take one now. */
  onReply?: (text: string) => void
}

const RISK_TITLE: Record<ApprovalRequest['risk'], string> = {
  read: 'Ler?',
  sensitive: 'Abrir um arquivo que pode conter segredos?',
  write: 'Alterar este arquivo?',
  exec: 'Executar este comando?',
  external: 'Usar esta ferramenta externa?'
}

/** Where the risk alone would ask the wrong question. */
const TOOL_TITLE: Record<string, string> = {
  start_process: 'Iniciar este processo?',
  stop_process: 'Parar este processo?',
  open_preview: 'Abrir este endereço na prévia?'
}

function SentAttachment({ part }: { part: AttachmentPart }) {
  const [preview, setPreview] = useState<string | null>(null)
  const image = part.mediaType.startsWith('image/')
  useEffect(() => {
    if (image) void api.attachments.preview(part.ref).then(setPreview)
  }, [image, part.ref])
  if (image && preview) return <img className="sent-image" src={preview} alt={part.name} title={part.name} />
  return (
    <span className="sent-file" title={part.name}>
      <FileText size={13} aria-hidden /> {part.name} <span className="sent-size">{formatFileSize(part.size)}</span>
    </span>
  )
}

const SHORT_REASONING = 120

function Reasoning({ text, active }: { text: string; active?: boolean }) {
  const [open, setOpen] = useState(false)
  const trimmed = text.trim()
  // Nothing to expand: an empty one is hidden, and a one-line one is just shown.
  if (!active && !trimmed) return null
  if (!active && trimmed.length <= SHORT_REASONING && !trimmed.includes('\n')) return <div className="reasoning-inline">{trimmed}</div>
  return (
    <div className={`reasoning${open ? ' open' : ''}`}>
      <button className="reasoning-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={13} className="chevron" />
        {active ? 'Raciocinando…' : 'Raciocínio concluído'}
      </button>
      {open && <div className="reasoning-body">{text}</div>}
    </div>
  )
}

function Diff({ before, after }: { before: string; after: string }) {
  return (
    <pre className="diff">
      {before.split('\n').map((line, index) => (
        <span className="diff-line removed" key={`-${index}`}>
          {line || ' '}
        </span>
      ))}
      {after.split('\n').map((line, index) => (
        <span className="diff-line added" key={`+${index}`}>
          {line || ' '}
        </span>
      ))}
    </pre>
  )
}

const RISK_HEAD: Record<ApprovalRequest['risk'], { label: string; Icon: typeof Eye }> = {
  read: { label: 'Leitura', Icon: Eye },
  sensitive: { label: 'Arquivo sensível', Icon: KeyRound },
  write: { label: 'Edição', Icon: FilePen },
  exec: { label: 'Comando', Icon: SquareTerminal },
  external: { label: 'Ferramenta externa', Icon: Plug }
}

/** One step per line, so a chain of commands reads as the list it is. */
function CommandPreview({ command }: { command: string }) {
  const steps = commandSteps(command)
  return (
    <pre className="approval-code approval-command">
      {(steps.length ? steps : [{ text: command, joiner: '' as const }]).map((step, index) => (
        <span className="command-step" key={index}>
          <span className="command-prompt" aria-hidden>$</span>
          <span className="command-text">
            {step.text}
            {step.joiner && <span className="command-joiner"> {step.joiner}</span>}
          </span>
        </span>
      ))}
    </pre>
  )
}

const MAX_ARG_LENGTH = 120

/** Arguments as key/value pairs, when every one fits on a line; otherwise null and the JSON is shown. */
function flatArguments(json: string): [string, string][] | null {
  let input: unknown
  try {
    input = JSON.parse(json)
  } catch {
    return null
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const entries = Object.entries(input as Record<string, unknown>)
  if (entries.length > 6) return null
  const pairs: [string, string][] = []
  for (const [key, value] of entries) {
    if (!['string', 'number', 'boolean'].includes(typeof value)) return null
    const text = String(value)
    if (text.length > MAX_ARG_LENGTH || /[\r\n\u0000-\u001f]/.test(text)) return null
    pairs.push([key, text])
  }
  return pairs
}

/** The tool and every argument it gets, readable at a glance, with the exact JSON one click away. */
function ToolCallPreview({ tool, json }: { tool: string; json: string }) {
  const pairs = flatArguments(json)
  const name = /^mcp__.+?__(.+)$/.exec(tool)?.[1] ?? tool
  if (!pairs) return <pre className="approval-code">{json}</pre>
  return (
    <>
      <div className="approval-call">
        <span className="approval-tool">{name}</span>
        {pairs.length === 0 && <span className="approval-arg none">sem argumentos</span>}
        {pairs.map(([key, value]) => (
          <span key={key} className="approval-arg">
            <span className="approval-arg-key">{key}</span>
            <span className="approval-arg-value">{value}</span>
          </span>
        ))}
      </div>
      {pairs.length > 0 && (
        <details className="approval-details">
          <summary>Ver JSON</summary>
          <pre className="approval-code">{json}</pre>
        </details>
      )}
    </>
  )
}

function ApprovalCard({ threadId, approval }: { threadId: string; approval: ApprovalRequest }) {
  const { preview } = approval
  const isPlan = preview.kind === 'plan'
  const title = isPlan ? 'Aprovar este plano?' : TOOL_TITLE[approval.tool] ?? RISK_TITLE[approval.risk]
  const { server } = approval
  const head = isPlan
    ? { label: 'Plano', Icon: ListChecks }
    : approval.risk === 'external' && server
      ? { label: server, Icon: Plug }
      : RISK_HEAD[approval.risk]
  const respond = (decision: ApprovalDecision) => void api.chat.respond(threadId, approval.id, decision)
  // Takes no focus when it appears: an Enter meant for the message box must never approve an action.
  return (
    <div className="approval" role="group" aria-label={title}>
      <div className="approval-head">
        <head.Icon size={13} aria-hidden />
        <span>Permissão · {head.label}</span>
        {preview.kind === 'command' && preview.cwd && (
          <span className="approval-where" title={preview.cwd}>
            <Folder size={12} aria-hidden /> {folderName(preview.cwd)}
          </span>
        )}
      </div>
      <div className="approval-title">{title}</div>
      {preview.kind === 'plan' && <><pre className="approval-code tall">{preview.text}</pre><p className="approval-note">Ao aprovar, edições comuns serão aceitas. Comandos, ferramentas externas e arquivos sensíveis continuam pedindo confirmação.</p></>}
      {preview.kind === 'command' && <CommandPreview command={preview.command} />}
      {preview.kind === 'path' && <pre className="approval-code">{preview.path}</pre>}
      {preview.kind === 'json' && <ToolCallPreview tool={approval.tool} json={preview.json} />}
      {preview.kind === 'edit' && (
        <>
          <div className="approval-path">{preview.path}</div>
          <Diff before={preview.before} after={preview.after} />
        </>
      )}
      {preview.kind === 'write' && (
        <>
          <div className="approval-path">{preview.path}</div>
          <pre className="approval-code tall">{preview.content}</pre>
        </>
      )}
      <div className="approval-actions">
        <button className="button primary" onClick={() => respond('allow')}>
          {isPlan ? 'Aprovar e executar' : 'Permitir'}
        </button>
        {!isPlan && approval.risk !== 'sensitive' && (
          <button className="button" onClick={() => respond('allow-always')}>
            Sempre nesta conversa
          </button>
        )}
        {!isPlan && approval.risk !== 'sensitive' && server && (
          <button
            className="button"
            title={`Permite qualquer ferramenta de ${server}, inclusive as que ainda não foram usadas, até o fim desta conversa.`}
            onClick={() => respond('allow-server')}
          >
            Tudo de {server} nesta conversa
          </button>
        )}
        <button className="button quiet" onClick={() => respond('deny')}>
          Negar
        </button>
      </div>
    </div>
  )
}

/**
 * Options to click, one question at a time. Takes no focus, like approvals: an Enter meant for the message box answers nothing.
 * Picking a single option moves to the next question; on the last one it sends, once every question has an answer.
 */
function QuestionCard({ threadId, request }: { threadId: string; request: QuestionRequest }) {
  const total = request.questions.length
  const [chosen, setChosen] = useState<string[][]>(() => request.questions.map(() => []))
  const [own, setOwn] = useState<string[]>(() => request.questions.map(() => ''))
  const [step, setStep] = useState(0)
  const instant = total === 1 && !request.questions[0].multiple
  const send = (answers: QuestionAnswer[] | null) => void api.chat.answer(threadId, request.id, answers)
  const answers = (picked = chosen): QuestionAnswer[] => picked.map((labels, index) => ({ chosen: labels, ...(own[index].trim() ? { other: own[index].trim() } : {}) }))
  const [writing, setWriting] = useState<boolean[]>(() => request.questions.map(() => false))
  const isAnswered = (index: number, picked = chosen): boolean => picked[index].length > 0 || own[index].trim() !== ''
  const complete = request.questions.every((_, index) => isAnswered(index))
  const last = step === total - 1
  /** A question can be opened once every one before it has an answer. */
  const reachable = (index: number): boolean => request.questions.slice(0, index).every((_, i) => isAnswered(i))
  const advance = (picked = chosen): void => {
    if (!isAnswered(step, picked)) return
    if (!last) return setStep(step + 1)
    if (request.questions.every((_, index) => isAnswered(index, picked))) send(answers(picked))
    else setStep(request.questions.findIndex((_, index) => !isAnswered(index, picked)))
  }
  const pick = (index: number, label: string, multiple: boolean): void => {
    if (instant) return send(answers([[label]]))
    const picked = chosen.map((labels, i) => (i !== index ? labels : multiple ? (labels.includes(label) ? labels.filter((l) => l !== label) : [...labels, label]) : [label]))
    setChosen(picked)
    if (!multiple) advance(picked)
  }
  // Number keys pick on the question shown, as long as nothing editable has the focus: typing a number in the message box answers nothing.
  const latestPick = useRef(pick)
  latestPick.current = pick
  useEffect(() => {
    const question = request.questions[step]
    const onKey = (event: KeyboardEvent): void => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
      const option = question.options[Number(event.key) - 1]
      if (!/^[1-9]$/.test(event.key) || !option) return
      event.preventDefault()
      latestPick.current(step, option.label, question.multiple === true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step, request])
  const plural = total > 1
  const index = step
  const question = request.questions[step]
  return (
    <div className="question-card" role="group" aria-label="Perguntas do modelo">
      <div className="question-head">
        <CircleHelp size={13} aria-hidden />
        <span>{plural ? `Pergunta ${step + 1} de ${total}` : 'Pergunta'}</span>
        {plural && (
          <span className="question-steps" role="tablist" aria-label="Perguntas">
            {request.questions.map((q, i) => (
              <button
                key={i}
                role="tab"
                aria-selected={i === step}
                aria-label={`Pergunta ${i + 1}${isAnswered(i) ? ', respondida' : ''}`}
                title={q.question}
                disabled={!reachable(i)}
                className={`question-dot${i === step ? ' current' : ''}${isAnswered(i) ? ' done' : ''}`}
                onClick={() => setStep(i)}
              />
            ))}
          </span>
        )}
        <button className="question-skip" onClick={() => send(null)}>
          Pular
        </button>
      </div>
      {[question].map((question) => (
        <div key={index} className="question">
          <div className="question-title">
            {question.question}
          </div>
          {question.multiple && <div className="question-hint">Escolha uma ou mais</div>}
          <div className="question-options">
            {question.options.map((option, optionIndex) => {
              const selected = chosen[index].includes(option.label)
              const key = optionIndex < 9
              return (
                <button
                  key={option.label}
                  className={`question-option${selected ? ' selected' : ''}`}
                  aria-label={option.label}
                  aria-description={option.description}
                  aria-keyshortcuts={key ? String(optionIndex + 1) : undefined}
                  aria-pressed={instant ? undefined : selected}
                  onClick={() => pick(index, option.label, question.multiple === true)}
                >
                  <span className={`question-marker${key && !selected ? ' key' : ''}${question.multiple ? ' square' : ''}`} aria-hidden>
                    {selected ? <Check size={12} strokeWidth={2.5} /> : key ? optionIndex + 1 : null}
                  </span>
                  <span className="question-text">
                    <span className="question-label">{option.label}</span>
                    {option.description && <span className="question-description">{option.description}</span>}
                  </span>
                  {instant && <ArrowRight size={14} className="question-go" aria-hidden />}
                </button>
              )
            })}
            {writing[index] || own[index] ? (
              <div className="question-own">
                <Pencil size={13} className="question-own-icon" aria-hidden />
                <input
                  autoFocus
                  aria-label={`Outra resposta: ${question.question}`}
                  placeholder="Escreva sua resposta…"
                  value={own[index]}
                  onChange={(event) => setOwn((all) => all.map((text, i) => (i === index ? event.target.value : text)))}
                  onBlur={() => setWriting((all) => all.map((open, i) => (i === index ? false : open)))}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') advance()
                    if (event.key === 'Escape') {
                      setOwn((all) => all.map((text, i) => (i === index ? '' : text)))
                      event.currentTarget.blur()
                    }
                  }}
                />
                {instant && own[index].trim() && (
                  <button className="question-send" aria-label="Responder" title="Responder (Enter)" onMouseDown={(event) => event.preventDefault()} onClick={() => send(answers())}>
                    <CornerDownLeft size={13} aria-hidden />
                  </button>
                )}
              </div>
            ) : (
              <button className="question-option question-other" onClick={() => setWriting((all) => all.map((open, i) => (i === index ? true : open)))}>
                <span className="question-marker plain" aria-hidden>
                  <Pencil size={12} />
                </span>
                <span className="question-label">Outra resposta…</span>
              </button>
            )}
          </div>
        </div>
      ))}
      {!instant && (
        <div className="question-actions">
          {step > 0 && (
            <button className="button quiet" onClick={() => setStep(step - 1)}>
              Voltar
            </button>
          )}
          {last ? (
            <button className="button primary" disabled={!complete} onClick={() => send(answers())}>
              Responder
            </button>
          ) : (
            <button className="button primary" disabled={!isAnswered(step)} onClick={() => setStep(step + 1)}>
              Próxima
            </button>
          )}
        </div>
      )}
    </div>
  )
}

const SKIPPED_PREFIX = 'O usuário pulou'
const OWN_WORDS = 'nas palavras do usuário: '

/** Reads back the answers from the text describeAnswers wrote, one per question. */
function answerTexts(questions: Question[], content: string): string[] {
  const marker = '\nResposta: '
  let cursor = 0
  return questions.map((question, index) => {
    const start = content.indexOf(`${question.question}${marker}`, cursor)
    if (start < 0) return ''
    const from = start + question.question.length + marker.length
    const next = questions[index + 1]
    const found = next ? content.indexOf(`\n\n${next.question}${marker}`, from) : -1
    const end = found < 0 ? content.length : found
    cursor = end
    return content.slice(from, end).trim()
  })
}

function AnswerText({ text }: { text: string }) {
  if (!text || text === 'sem resposta') return <span className="question-answer none">Sem resposta</span>
  const at = text.indexOf(OWN_WORDS)
  // Once chosen, "(recomendado)" is the model's pitch, not part of the answer.
  const picked = (at < 0 ? text : text.slice(0, at).replace(/;\s*$/, '')).replace(/\s*\((?:recomendad[oa]|recommended)\)/gi, '')
  const own = at < 0 ? '' : text.slice(at + OWN_WORDS.length)
  return (
    <span className="question-answer">
      {picked}
      {picked && own && ' · '}
      {own && <q>{own}</q>}
    </span>
  )
}

function isQuestionList(input: unknown): input is { questions: Question[] } {
  const questions = (input as { questions?: unknown } | null)?.questions
  return Array.isArray(questions) && questions.every((q) => typeof q?.question === 'string' && Array.isArray(q?.options))
}

/** The model's questions in the transcript: the card while it waits, then what was answered. */
function QuestionBlock({ call, result, request, threadId, running }: { call: ToolCallPart; result: ToolResultPart | undefined; request: QuestionRequest | undefined; threadId: string; running: boolean }) {
  if (request) return <QuestionCard threadId={threadId} request={request} />
  const { questions } = call.input as { questions: Question[] }
  const skipped = result && !result.isError && result.content.startsWith(SKIPPED_PREFIX)
  const answered = result && !result.isError && !skipped
  const texts = answered ? answerTexts(questions, result.content) : []
  const note = !result
    ? running ? 'Preparando as perguntas…' : 'Não respondidas: a execução parou antes.'
    : result.isError
      ? result.content
      : skipped
        ? 'Você pulou estas perguntas.'
        : ''
  return (
    <div className={`question-summary${answered ? '' : ' muted'}`} role="group" aria-label="Perguntas respondidas">
      {questions.map((question, index) => (
        <div key={index} className="question-summary-row">
          <span className="question-summary-question">
            <CircleHelp size={13} aria-hidden />
            {question.question}
          </span>
          {answered && (
            <span className="question-summary-answer">
              <Check size={13} aria-hidden />
              <AnswerText text={texts[index]} />
            </span>
          )}
        </div>
      ))}
      {note && <div className="question-summary-note">{note}</div>}
    </div>
  )
}

function ToolRow({
  call,
  result,
  approval,
  question,
  threadId,
  interrupted
}: {
  call: ToolCallPart
  result: ToolResultPart | undefined
  approval: ApprovalRequest | undefined
  question?: QuestionRequest
  threadId: string
  interrupted: boolean
}) {
  const [expanded, setExpanded] = useState<boolean | null>(null)
  const summary = toolSummary(call.input)
  const status = result
    ? result.denied
      ? 'denied'
      : result.isError
        ? 'error'
        : 'ok'
    : interrupted
      ? 'stopped'
      : approval || question
        ? 'waiting'
        : 'running'
  const failed = status === 'error' || status === 'denied'
  useEffect(() => {
    if (failed) setExpanded((current) => current === true ? true : null)
  }, [failed])
  const statusText = { ok: '', denied: 'não permitido', error: 'erro', stopped: 'não concluído', waiting: '', running: 'executando' }[status]
  const open = expanded ?? (status === 'error' || status === 'denied')
  // While it waits, the card says everything the row would: show the action once.
  if (approval) {
    return (
      <div className="tool tool-waiting">
        <ApprovalCard threadId={threadId} approval={approval} />
      </div>
    )
  }
  return (
    <div className={`tool tool-${status}`}>
      <button className="tool-row" aria-expanded={open} onClick={() => setExpanded(!open)}>
        <ChevronRight size={13} className={`chevron${open ? ' rotated' : ''}`} />
        <span className="tool-name">{shortToolName(call.name)}</span>
        <span className="tool-summary">{summary}</span>
        {statusText && <span className="tool-status">{statusText}</span>}
      </button>
      {approval && <ApprovalCard threadId={threadId} approval={approval} />}
      {question && <QuestionCard threadId={threadId} request={question} />}
      {open && (
        <div className="tool-detail">
          <pre>{JSON.stringify(call.input, null, 2)}</pre>
          {result && <pre className={result.isError ? 'tool-output failed' : 'tool-output'}>{result.content}</pre>}
          {result?.images?.map((image) => <SentAttachment key={image.ref} part={image} />)}
        </div>
      )}
    </div>
  )
}

/**
 * The steps of one turn, from the first assistant message to the last one the same model wrote
 * with only tool results between them. Shown as one block, so the work folds into a few rows.
 */
interface TurnProps {
  messages: Message[]
  showHeader: boolean
  handoff: boolean
  models: ModelInfo[]
  /** Results by assistant message, then by call: ids can repeat between messages. */
  results: Map<string, Map<string, ToolResultPart>>
  approvals: ApprovalRequest[]
  questions: QuestionRequest[]
  threadId: string
  running: boolean
  /** The newest assistant message, when it is in this turn: only its unanswered calls can still be in progress. */
  latestId?: string
  /** Output of commands still running, by call. Only the turn with the newest message gets it. */
  toolOutput?: Record<string, string>
  /** Set when this reply closes asking yes or no and can be answered now: sends the answer. */
  reply?: (text: string) => void
}

/** A thought or a call between two pieces of prose, with where it came from. */
type WorkStep =
  | { kind: 'thought'; key: string; text: string }
  | CallStep

interface CallStep {
  kind: 'call'
  key: string
  call: ToolCallPart
  result: ToolResultPart | undefined
  /** From the newest assistant message: the only one whose calls can still run or wait. */
  latest: boolean
}

/** What a running command has printed, following the end unless the reader scrolled up. */
function LiveOutput({ text }: { text: string }) {
  const box = useRef<HTMLPreElement>(null)
  const stuck = useRef(true)
  const shown = useMemo(() => readableOutput(text).replace(/\n+$/, ''), [text])
  useLayoutEffect(() => {
    const element = box.current
    if (element && stuck.current) element.scrollTop = element.scrollHeight
  }, [shown])
  if (!shown.trim()) return null
  return (
    <pre
      ref={box}
      className="tool-live"
      aria-label="Saída do comando em execução"
      aria-live="off"
      onScroll={(event) => {
        const element = event.currentTarget
        stuck.current = element.scrollHeight - element.scrollTop - element.clientHeight < 8
      }}
    >
      {shown}
    </pre>
  )
}

/** Screens these calls wrote or changed, one click from the isolated preview. Outside the group's body, so it shows while folded. */
function PrototypeLinks({ steps }: { steps: CallStep[] }) {
  const files = useContext(FileLinkContext)
  const [problem, setProblem] = useState<string | null>(null)
  if (!files) return null
  const paths = [
    ...new Set(
      steps.flatMap(({ call, result }) => {
        if (call.name !== 'write_file' && call.name !== 'edit_file') return []
        if (!result || result.isError || result.denied) return []
        const path = prototypePath((call.input as { path?: unknown }).path)
        return path ? [path] : []
      })
    )
  ]
  if (!paths.length) return null
  return (
    <div className="prototype-links">
      {paths.map((path) => (
        <button
          key={path}
          className="chip prototype-link"
          title={`Abrir ${path} na prévia isolada`}
          onClick={() => api.project.openPrototype(files.threadId, path).then(() => setProblem(null), (error: unknown) => setProblem(remoteErrorMessage(error)))}
        >
          <Eye size={12} aria-hidden />
          Abrir protótipo
          <span className="prototype-link-name">{prototypeName(path)}</span>
        </button>
      ))}
      {problem && <span className="prototype-problem" role="alert">{problem}</span>}
    </div>
  )
}

/**
 * The work between two pieces of prose, folded into one row: every call and the thoughts around
 * them, across the steps of the turn. Opening it shows them in order.
 */
function ToolGroup({ work, props }: { work: WorkStep[]; props: TurnProps }) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const calls = work.filter((step): step is CallStep => step.kind === 'call')
  // A call without a result in an older message was cut off: only the newest can still be running.
  const canRun = (step: CallStep): boolean => props.running && step.latest
  const approvalOf = (step: CallStep) => (step.latest ? props.approvals.find((entry) => entry.callId === step.call.id) : undefined)
  const questionOf = (step: CallStep) => (step.latest ? props.questions.find((entry) => entry.callId === step.call.id) : undefined)
  const waitingSteps = calls.filter((step) => approvalOf(step) || questionOf(step))
  const waiting = waitingSteps.length > 0
  const failed = calls.some(({ result }) => (result ? result.isError || result.denied : false))
  // Never ran: the run stopped before it, often while waiting for permission. Nothing failed, so it stays quiet.
  const stopped = calls.some((step) => !step.result && !canRun(step))
  const active = calls.find((step) => !step.result && canRun(step))
  const executing = !!active && !waiting
  const liveOutput = executing && active ? props.toolOutput?.[active.call.id] : undefined
  // Approval controls can never be hidden. Manual expansion survives completion.
  // A failure stays closed: the header already marks it, and the failed call inside opens with the group.
  const open = waiting || expanded
  // Opened only because something waits: just that, not the whole history of the turn.
  // The rest stays mounted, hidden, so details opened by hand survive.
  const visible = (step: WorkStep): boolean => expanded || (step.kind === 'call' && waitingSteps.includes(step))
  const shown = work.filter(visible)
  // A lone approval card is its own frame: a second rule beside the timeline is just noise.
  const lone = shown.length === 1 && shown[0].kind === 'call' && !!approvalOf(shown[0])
  // A lone call needs no count; the summary already names it.
  const count = calls.length > 1 ? `${calls.length} chamadas` : ''
  // While waiting, the card below and the status above the message box already say so.
  const status = waiting ? '' : executing ? 'Executando' : failed ? 'Com falha ou recusa' : stopped ? 'Não concluído' : 'Concluído'
  // The check mark already says "done" on screen; the word stays for screen readers.
  const quietStatus = status === 'Concluído'
  const activities = [...new Set(calls.map(({ call }) => toolActivity(call.name, call.input)))]
  const summary = executing && active ? toolActivity(active.call.name, active.call.input) : activities.slice(0, 2).join(' · ') + (activities.length > 2 ? ` · +${activities.length - 2}` : '')
  return (
    <div className={`tool-group${failed ? ' tool-group-failed' : ''}`}>
      <button className="tool-group-toggle" aria-expanded={open} aria-controls={id} onClick={() => setExpanded(!open)}>
        <ChevronRight size={13} className={`chevron${open ? ' rotated' : ''}`} aria-hidden />
        {executing ? <Loader2 size={13} className="spin" aria-hidden /> : failed ? <AlertTriangle size={13} aria-hidden /> : stopped ? <CircleSlash size={13} aria-hidden /> : !waiting ? <Check size={13} aria-hidden /> : null}
        <span className="tool-group-summary" title={summary}>{summary}</span>
        {count && <span className="tool-group-count">{count}</span>}
        {status && <span className={quietStatus ? 'visually-hidden' : 'tool-group-status'}>{status}</span>}
      </button>
      {liveOutput && <LiveOutput text={liveOutput} />}
      <PrototypeLinks steps={calls} />
      <div id={id} className={`tool-group-body${lone ? ' lone-approval' : ''}`} hidden={!open}>
        {work.map((step) => (
          <div key={step.key} className="work-step" hidden={!visible(step)}>
            {step.kind === 'thought' ? (
              <Reasoning text={step.text} />
            ) : (
              <ToolRow call={step.call} result={step.result} approval={approvalOf(step)} question={questionOf(step)} threadId={props.threadId} interrupted={!canRun(step)} />
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * Prose stays in order; the calls and thoughts between two pieces of it fold into one group, even
 * across steps. Thoughts with no call beside them stay as they were.
 */
function turnParts(props: TurnProps): ReactNode[] {
  const nodes: ReactNode[] = []
  let work: WorkStep[] = []
  const flush = (): void => {
    if (work.some((step) => step.kind === 'call')) nodes.push(<ToolGroup key={`tools-${work[0].key}`} work={work} props={props} />)
    else for (const step of work) if (step.kind === 'thought') nodes.push(<Reasoning key={step.key} text={step.text} />)
    work = []
  }
  for (const message of props.messages) {
    const results = props.results.get(message.id) ?? NO_RESULTS
    const latest = message.id === props.latestId
    message.parts.forEach((part, index) => {
      const key = `${message.id}-${index}`
      if (part.type === 'tool_call' && part.name === ASK_TOOL && isQuestionList(part.input)) {
        flush()
        nodes.push(
          <QuestionBlock
            key={`ask-${key}`}
            call={part}
            result={results.get(part.id)}
            request={latest ? props.questions.find((entry) => entry.callId === part.id) : undefined}
            threadId={props.threadId}
            running={props.running && latest}
          />
        )
      } else if (part.type === 'tool_call') {
        if (part.name !== PLAN_TOOL) work.push({ kind: 'call', key, call: part, result: results.get(part.id), latest })
      } else if (part.type === 'reasoning') {
        if (part.text.trim()) work.push({ kind: 'thought', key, text: part.text })
      } else if (part.type === 'text') {
        flush()
        nodes.push(<Markdown key={key} text={part.text} />)
      }
    })
    const plans = latest ? props.approvals.filter((approval) => approval.preview.kind === 'plan' && approval.callId === message.id) : []
    if (plans.length) {
      flush()
      for (const approval of plans) nodes.push(<ApprovalCard key={approval.id} threadId={props.threadId} approval={approval} />)
    }
  }
  flush()
  return nodes
}

const YES_NO = ['Sim', 'Não'] as const

/** One click answers a closing yes-or-no question, as if typed. Takes no focus: an Enter meant for the message box sends only what was written there. */
function YesNoReply({ onReply }: { onReply(text: string): void }) {
  return (
    <div className="yes-no" role="group" aria-label="Responder à pergunta">
      {YES_NO.map((answer) => (
        <button key={answer} className="button" title={`Enviar “${answer}”`} onClick={() => onReply(answer)}>
          {answer}
        </button>
      ))}
    </div>
  )
}

const AssistantTurn = memo(function AssistantTurn(props: TurnProps) {
  const { messages, showHeader, handoff, models } = props
  const first = messages[0]
  // Only the last step can end the turn; a stopped or refused one never has steps after it.
  const message = messages[messages.length - 1]
  return (
    <article className={`turn assistant${showHeader ? '' : ' continued'}${message.excluded ? ' refused' : ''}`}>
      {showHeader && (
        <header className="turn-header">
          <span className={`node${handoff ? ' handoff' : ''}`} aria-hidden />
          <span className="author">{modelLabel(first.model, models)}</span>
          <span className="provider">{providerLabel(first.model, models)}</span>
          {handoff && <span className="handoff-tag">assumiu aqui</span>}
        </header>
      )}
      {turnParts(props)}
      {props.reply && <YesNoReply onReply={props.reply} />}
      {message.stop === 'aborted' && <div className="turn-note">Interrompido por você.</div>}
      {message.excluded && <div className="turn-note">Esta resposta fica fora do contexto dos próximos modelos.</div>}
    </article>
  )
})

const NO_APPROVALS: ApprovalRequest[] = []
const NO_QUESTIONS: QuestionRequest[] = []

/**
 * Results for each assistant message, taken from the tool message right after it.
 * Ids can't be matched across the whole thread: some servers reuse them on every turn.
 */
function resultsByMessage(messages: Message[]): Map<string, Map<string, ToolResultPart>> {
  const byMessage = new Map<string, Map<string, ToolResultPart>>()
  messages.forEach((message, index) => {
    const next = messages[index + 1]
    if (message.role !== 'assistant' || next?.role !== 'tool') return
    const results = new Map<string, ToolResultPart>()
    for (const part of next.parts) if (part.type === 'tool_result') results.set(part.callId, part)
    byMessage.set(message.id, results)
  })
  return byMessage
}

const NO_RESULTS = new Map<string, ToolResultPart>()

type Row =
  | { kind: 'user'; message: Message }
  | { kind: 'check'; message: Message; text: string }
  | { kind: 'cut'; summary: string; createdAt: number }
  | { kind: 'assistant'; messages: Message[]; showHeader: boolean; handoff: boolean }

interface Layout {
  rows: Row[]
  previousAuthor: ModelRef | null
  namedInTurn: ModelRef | null
}

/**
 * What the transcript shows, in order. The steps one model takes in a row, with only tool results
 * between them, become one turn, so their calls fold together. Computed once per change of the
 * history, so a turn keeps its identity while tokens stream.
 */
function layout(messages: Message[], compactions: Thread['compactions']): Layout {
  const cuts = new Map((compactions ?? []).map((compaction) => [compaction.upTo, compaction]))
  const rows: Row[] = []
  let previousAuthor: ModelRef | null = null
  let previousRole: Message['role'] | null = null
  // The model whose name is showing for the current turn, so later steps can skip repeating it.
  let namedInTurn: ModelRef | null = null
  messages.forEach((message, index) => {
    const cut = cuts.get(index)
    if (cut) rows.push({ kind: 'cut', summary: cut.summary, createdAt: cut.createdAt })
    if (message.role === 'tool') {
      previousRole = 'tool'
      return
    }
    const check = message.parts.find((part) => part.type === 'text' && part.appContext === 'check')
    if (message.role === 'user' && check && isAppMessage(message)) {
      // Part of the agent's work, not something the person said: the same model carries on below.
      previousRole = 'tool'
      rows.push({ kind: 'check', message, text: (check as { text: string }).text })
      return
    }
    if (message.role === 'user') {
      previousRole = 'user'
      namedInTurn = null
      rows.push({ kind: 'user', message })
      return
    }
    if (message.parts.every((part) => part.type === 'tool_call' && part.name === PLAN_TOOL)) {
      previousRole = 'assistant'
      return
    }
    const continued = previousRole === 'tool' && sameModel(namedInTurn, message.model)
    const handoff = previousAuthor !== null && !sameModel(previousAuthor, message.model)
    previousAuthor = message.model ?? previousAuthor
    previousRole = 'assistant'
    namedInTurn = message.model ?? namedInTurn
    const current = rows.at(-1)
    const before = current?.kind === 'assistant' ? current.messages.at(-1) : undefined
    // A stopped or refused step closes its turn, and a refused one stands alone.
    if (continued && current?.kind === 'assistant' && before && before.stop !== 'aborted' && !before.excluded && !message.excluded) {
      current.messages.push(message)
      return
    }
    rows.push({ kind: 'assistant', messages: [message], showHeader: !continued, handoff })
  })
  return { rows, previousAuthor, namedInTurn }
}

/** A failed project check the app sent back to the model, read from the text the runner wrote. */
function CheckFailure({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const head = /the project check `([^`]*)` failed[^(]*\(attempt (\d+) of (\d+)\)/.exec(text)
  const output = text.slice(text.indexOf(']\n\n') + 3)
  return (
    <div className="check-failure tool-group tool-group-failed">
      <button className="tool-group-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <ChevronRight size={13} className={`chevron${open ? ' rotated' : ''}`} aria-hidden />
        <AlertTriangle size={13} aria-hidden />
        <span className="tool-group-summary">Verificação do projeto falhou{head ? `: ${head[1]}` : ''}</span>
        {head && <span className="tool-group-count">enviada ao modelo · {head[2]} de {head[3]}</span>}
      </button>
      <div id={id} className="tool-group-body" hidden={!open}>
        <div className="tool-detail">
          <pre className="tool-output failed">{output}</pre>
        </div>
      </div>
    </div>
  )
}

/** The instructions a /name sent with the person's message, folded: what the model read, one click away. */
function SentSkill({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const body = /<skill name="[^"]*">\n([\s\S]*)\n<\/skill>$/.exec(text)?.[1] ?? text
  const lines = body.split('\n').length
  return (
    <div className="sent-skill">
      <button className="sent-skill-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <ChevronRight size={12} className={`chevron${open ? ' rotated' : ''}`} aria-hidden />
        Instruções da skill enviadas junto · {lines} {lines === 1 ? 'linha' : 'linhas'}
      </button>
      <pre id={id} className="sent-skill-body" hidden={!open}>{body}</pre>
    </div>
  )
}

/** Where the older messages stopped being sent to models, with the summary that stands in for them. */
function CompactionDivider({ summary }: { summary: string }) {
  return (
    <details className="compaction-divider">
      <summary>Compactada aqui · ver resumo</summary>
      <div className="compaction-summary">{summary}</div>
    </details>
  )
}

export function Transcript({ thread, models, live, running, approvals, questions, notices, error, toolOutput, onRetry, onChangeModel, onRunCommand, onReply }: TranscriptProps) {
  // Stable identity, so finished messages don't re-render on every token.
  const latestRun = useRef(onRunCommand)
  latestRun.current = onRunCommand
  const runCommand = useCallback((command: string) => latestRun.current(command), [])
  const latestReply = useRef(onReply)
  latestReply.current = onReply
  const reply = useCallback((text: string) => latestReply.current?.(text), [])
  // Kept as one object, so the viewer doesn't reload the file on every streamed token.
  const [viewingFile, setViewingFile] = useState<Viewing | null>(null)
  const closeFile = useCallback(() => setViewingFile(null), [])
  const fileLinks = useMemo<FileLinks | null>(
    () => (thread.workspace ? { threadId: thread.id, view: (path) => setViewingFile({ kind: 'file', path }) } : null),
    [thread.id, thread.workspace]
  )
  useEffect(() => setViewingFile(null), [thread.id])
  const scroller = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  const results = useMemo(() => resultsByMessage(thread.messages), [thread.messages])
  const latestAssistant = thread.messages.findLast((message) => message.role === 'assistant')
  // Only the very last message, and only while nothing runs or failed: the buttons never outlive the question.
  const last = thread.messages.at(-1)
  const askingYesOrNo = onReply && !running && !error && last && asksYesOrNo(last) ? last : null

  useEffect(() => {
    stuck.current = true
  }, [thread.id])

  // Follows new output, unless the reader has scrolled up to look at something.
  useLayoutEffect(() => {
    const element = scroller.current
    if (element && stuck.current) element.scrollTop = element.scrollHeight
  })

  const { rows, previousAuthor, namedInTurn } = useMemo(() => layout(thread.messages, thread.compactions), [thread.messages, thread.compactions])
  const withDividers = rows.map((row) => {
    switch (row.kind) {
      case 'cut':
        return <CompactionDivider key={`compaction-${row.createdAt}`} summary={row.summary} />
      case 'check':
        return <CheckFailure key={row.message.id} text={row.text} />
      case 'user': {
        const { message } = row
        const text = message.parts.map((part) => (part.type === 'text' && !part.appContext ? part.text : '')).join('')
        const skill = message.parts.find((part): part is TextPart => part.type === 'text' && part.appContext === 'skill')
        const command = skill?.skill ? `/${skill.skill}` : null
        const rest = command && text.startsWith(command) ? text.slice(command.length).trim() : null
        return (
          <article className="turn user" key={message.id}>
            <span className="node hollow" aria-hidden />
            {message.parts.some((part) => part.type === 'attachment') && (
              <div className="sent-attachments">
                {message.parts.flatMap((part) => (part.type === 'attachment' ? [<SentAttachment key={part.ref} part={part} />] : []))}
              </div>
            )}
            {rest !== null ? (
              <div className="user-text"><span className="skill-command">{command}</span>{rest && ` ${rest}`}</div>
            ) : text && <div className="user-text">{text}</div>}
            {skill && <SentSkill text={skill.text} />}
            {message.parts.some((part) => part.type === 'text' && part.appContext === 'plan') && <div className="turn-note">Modo Plano · investigar e aguardar aprovação antes de executar</div>}
          </article>
        )
      }
      case 'assistant': {
        const hasLatest = !!latestAssistant && row.messages.includes(latestAssistant)
        return (
          <AssistantTurn
            key={row.messages[0].id}
            messages={row.messages}
            showHeader={row.showHeader}
            handoff={row.handoff}
            models={models}
            results={results}
            approvals={hasLatest ? approvals : NO_APPROVALS}
            questions={hasLatest ? questions : NO_QUESTIONS}
            threadId={thread.id}
            running={running}
            latestId={hasLatest ? latestAssistant.id : undefined}
            toolOutput={hasLatest ? toolOutput : undefined}
            reply={askingYesOrNo && row.messages.at(-1) === askingYesOrNo ? reply : undefined}
          />
        )
      }
    }
  })

  const liveTurn = live && (live.text || live.reasoning)
  const nextModel = thread.model
  const liveHandoff = previousAuthor !== null && !sameModel(previousAuthor, nextModel)
  const liveContinues = thread.messages.at(-1)?.role === 'tool' && sameModel(namedInTurn, nextModel)

  return (
    <div
      className="transcript"
      ref={scroller}
      aria-busy={running}
      onScroll={(event) => {
        const element = event.currentTarget
        stuck.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60
      }}
    >
      <div className="transcript-inner">
        {/* Links to project files open them; without a project there is nothing to open. */}
        <FileLinkContext.Provider value={fileLinks}>
          {/* Finished messages only: a command still being written must not be runnable. */}
          <RunCommandContext.Provider value={runCommand}>{withDividers}</RunCommandContext.Provider>

          {liveTurn && (
            <article className={`turn assistant live${liveContinues ? ' continued' : ''}`}>
              {!liveContinues && (
                <header className="turn-header">
                  <span className={`node pulse${liveHandoff ? ' handoff' : ''}`} aria-hidden />
                  <span className="author">{modelLabel(nextModel, models)}</span>
                  <span className="provider">{providerLabel(nextModel, models)}</span>
                  {liveHandoff && <span className="handoff-tag">assumiu aqui</span>}
                </header>
              )}
              {live.reasoning && <Reasoning text={live.reasoning} active={!live.text} />}
              {live.text && <Markdown text={live.text} />}
            </article>
          )}
        </FileLinkContext.Provider>

        {notices.map((notice) => (
          <div className="notice" key={notice} role="status">
            {notice}
          </div>
        ))}

        {error && (
          <div className="error-block" role="alert">
            <AlertTriangle size={15} aria-hidden />
            <div className="error-content">
              <p className="error-text">{error}</p>
              <div className="error-actions">
                <button className="button" onClick={onRetry}>
                  <RotateCcw size={13} aria-hidden /> Tentar de novo
                </button>
                <button className="button" onClick={onChangeModel}>
                  <Shuffle size={13} aria-hidden /> Trocar de modelo
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      {viewingFile && <Viewer threadId={thread.id} viewing={viewingFile} onClose={closeFile} />}
    </div>
  )
}
