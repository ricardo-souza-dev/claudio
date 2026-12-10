import { Check, CornerDownLeft, Loader2, Pause, Play, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ApprovalRequest, OutgoingAttachment, Part, PlanItem, QuestionRequest, Thread } from '../../shared/types'
import { PLAN_TOOL } from '../../shared/types'
import { outputSinceLastUser } from '../../shared/usage'
import { formatElapsed, formatTokens, shortToolName } from './format'
import type { LiveTurn } from './store'

const CHARS_PER_TOKEN = 4

function Plan({ items, running }: { items: PlanItem[]; running: boolean }) {
  const list = useRef<HTMLUListElement>(null)
  // The task being worked on, else the first pending one, else the last.
  const current = (() => {
    const active = items.findIndex((item) => item.status === 'in_progress')
    if (active >= 0) return active
    const pending = items.findIndex((item) => item.status !== 'completed')
    return pending >= 0 ? pending : items.length - 1
  })()
  useEffect(() => {
    const box = list.current
    const row = box?.children[current] as HTMLElement | undefined
    if (!box || !row) return
    // Scroll only the list itself, never the page around it.
    const top = row.offsetTop - box.offsetTop
    box.scrollTop = Math.max(0, top - (box.clientHeight - row.offsetHeight) / 2)
  }, [current, items.length])
  return (
    <ul ref={list} className="plan" aria-label={running ? 'Tarefas em andamento' : 'Tarefas pendentes'}>
      {items.map((item, index) => (
        <li key={index} className={`plan-item ${item.status}`}>
          <span className="plan-mark" aria-hidden>
            {item.status === 'completed' ? <Check size={13} /> : item.status === 'in_progress' ? (running ? <Loader2 size={13} className="spin" /> : <Pause size={13} />) : <span className="plan-dot" />}
          </span>
          {item.content}
        </li>
      ))}
    </ul>
  )
}

/** What the run is doing right now, in a few words. */
function activityOf(thread: Thread, live: LiveTurn | undefined, waiting: boolean): { label: string; callId?: string } {
  if (waiting) return { label: 'Aguardando você' }
  if (live?.text) return { label: 'Escrevendo' }
  if (live?.reasoning) return { label: 'Raciocinando' }

  const assistant = thread.messages.findLast((message) => message.role === 'assistant')
  const results = thread.messages.at(-1)?.role === 'tool' ? thread.messages.at(-1)!.parts : []
  const answered = new Set(results.flatMap((part: Part) => (part.type === 'tool_result' ? [part.callId] : [])))
  const pending = assistant?.parts.find((part) => part.type === 'tool_call' && part.name !== PLAN_TOOL && !answered.has(part.id))
  if (pending?.type === 'tool_call' && thread.messages.at(-1)?.role !== 'user') return { label: `Executando ${shortToolName(pending.name)}`, callId: pending.id }
  return { label: 'Pensando' }
}

function RunStatus({ thread, live, waiting }: { thread: Thread; live: LiveTurn | undefined; waiting: boolean }) {
  const [now, setNow] = useState(Date.now())
  // Time spent waiting for the person is theirs, not the model's: the clock stops meanwhile.
  const paused = useRef({ total: 0, since: null as number | null, run: live?.startedAt })

  if (paused.current.run !== live?.startedAt) paused.current = { total: 0, since: null, run: live?.startedAt }
  if (waiting && paused.current.since === null) paused.current.since = Date.now()
  if (!waiting && paused.current.since !== null) {
    paused.current.total += Date.now() - paused.current.since
    paused.current.since = null
  }

  useEffect(() => {
    if (waiting) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [waiting])

  // Exact counts only arrive when each step ends, so the step in progress is estimated.
  const streamed = (live?.text.length ?? 0) + (live?.reasoning.length ?? 0)
  const tokens = outputSinceLastUser(thread.messages) + Math.ceil(streamed / CHARS_PER_TOKEN)
  const until = paused.current.since ?? Math.max(now, Date.now() - 999)
  const elapsed = live?.startedAt ? formatElapsed(Math.max(0, until - live.startedAt - paused.current.total)) : null
  const activity = activityOf(thread, live, waiting)
  // The tool's own clock: the run's clock also counts the model and the calls before it.
  const toolStartedAt = activity.callId && live?.tool?.callId === activity.callId ? live.tool.startedAt : null
  const toolElapsed = toolStartedAt ? formatElapsed(Math.max(0, until - toolStartedAt)) : null

  return (
    <div className={`run-status${waiting ? '' : ' busy'}`} role="status">
      <span className="node small" aria-hidden />
      <span className="run-activity">{activity.label}</span>
      {toolElapsed && <span className="run-figure" title="Tempo desta ferramenta">{toolElapsed}</span>}
      {elapsed && (
        <span className="run-figure" title={['Tempo total desde a sua mensagem', tokens > 0 ? `${formatTokens(tokens)} tokens de saída` : ''].filter(Boolean).join(' · ')}>
          {toolElapsed ? `total ${elapsed}` : elapsed}
        </span>
      )}
    </div>
  )
}

export interface QueuedMessage {
  text: string
  attachments: OutgoingAttachment[]
}

function describeQueued(message: QueuedMessage): string {
  const names = message.attachments.map((file) => file.name).join(', ')
  return [message.text.trim(), names && `(${names})`].filter(Boolean).join(' ')
}

interface LivePanelProps {
  thread: Thread
  live: LiveTurn | undefined
  running: boolean
  approvals: ApprovalRequest[]
  questions: QuestionRequest[]
  queue: QueuedMessage[]
  onContinue?: () => void
  onSendNow(index: number): void
  onRemove(index: number): void
}

/** What is happening now, pinned above the message box: the task list, the status and the queue. */
export function LivePanel({ thread, live, running, approvals, questions, queue, onContinue, onSendNow, onRemove }: LivePanelProps) {
  const plan = thread.plan ?? []
  const showPlan = plan.length > 0 && (running || plan.some((item) => item.status !== 'completed'))
  const interrupted = !running && thread.lastRun === 'aborted'
  if (!showPlan && !running && !interrupted && queue.length === 0) return null

  return (
    <div className="live-panel">
      {!running && (showPlan || interrupted) && (
        <div className="plan-paused">
          <div className="plan-status" role="status">
            {interrupted ? 'Execução interrompida.' : 'Nenhuma execução em andamento.'}
            {showPlan && ' Tarefas não concluídas foram mantidas.'}
          </div>
          <button className="button continue-button" disabled={!onContinue} onClick={onContinue} title="Enviar “Continue de onde parou.” com o modelo selecionado">
            <Play size={12} aria-hidden /> <span>Continuar</span>
          </button>
        </div>
      )}
      {showPlan && <Plan items={plan} running={running} />}
      {running && <RunStatus thread={thread} live={live} waiting={approvals.length > 0 || questions.length > 0} />}
      {queue.length > 0 && (
        <ul className="queue" aria-label="Mensagens na fila">
          {queue.map((message, index) => (
            <li key={index} className="queued">
              <span className="queued-label">Na fila</span>
              <span className="queued-text">{describeQueued(message)}</span>
              <button className="queued-action" onClick={() => onSendNow(index)} title={running ? 'Interrompe o trabalho atual e envia esta mensagem' : 'Enviar esta mensagem'}>
                <CornerDownLeft size={12} aria-hidden /> Enviar agora
              </button>
              <button className="icon-button" aria-label={`Remover da fila: ${describeQueued(message)}`} title="Remover da fila" onClick={() => onRemove(index)}>
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
