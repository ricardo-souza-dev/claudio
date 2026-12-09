import { useEffect, useId, useMemo, useState } from 'react'
import {
  Activity,
  Ban,
  CircleCheck,
  CircleDollarSign,
  CircleStop,
  CircleX,
  FilePen,
  FilePlus,
  FileText,
  FoldVertical,
  FolderOpen,
  ListChecks,
  Lock,
  MessageCircleQuestionMark,
  Plug,
  Search,
  ShieldCheck,
  ShieldX,
  SquareTerminal,
  TriangleAlert,
  Undo2,
  Wrench,
  type LucideIcon
} from 'lucide-react'
import {
  CACHE_CAUSE_LABELS,
  DECISION_LABELS,
  describeEntry,
  summarizeActivity,
  type ActivityEntry,
  type CacheLossCause,
  type TimelineItem,
  type ToolDecision
} from '../../shared/activity'
import { modelKey, type ModelInfo } from '../../shared/types'
import { formatElapsed, formatEstimatedUsd, formatTokens, modelLabel } from './format'
import { api } from './store'

const TIMELINE_LIMIT = 150
const DAY_MS = 86_400_000

const time = (at: number): string => new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const share = (part: number, whole: number): string => {
  const fraction = whole > 0 ? part / whole : 0
  return fraction > 0 && fraction < 0.01 ? '<1%' : `${Math.round(fraction * 100)}%`
}
/** How far a bar fills. Any share above zero keeps a sliver, so it never reads as nothing. */
const fill = (part: number, whole: number): string => {
  const fraction = whole > 0 ? Math.min(1, Math.max(0, part / whole)) : 0
  return `${fraction > 0 ? Math.max(fraction * 100, 2) : 0}%`
}
const formatCount = (value: number): string => value.toLocaleString('pt-BR')

const TOOL_ICONS: Record<string, LucideIcon> = {
  read_file: FileText,
  write_file: FilePlus,
  edit_file: FilePen,
  list_dir: FolderOpen,
  search: Search,
  run_command: SquareTerminal,
  update_plan: ListChecks,
  ask_user: MessageCircleQuestionMark
}

type ToolEntry = Extract<ActivityEntry, { type: 'tool' }>

interface TimelineEvent {
  entry: ActivityEntry
  item: TimelineItem
}

interface Props {
  threadId: string
  running: boolean
  refreshKey: number
  models: ModelInfo[]
}

/** `mcp__server__tool` keeps the server apart, so the tool itself leads. */
function toolParts(tool: string): { server: string | null; name: string } {
  const match = /^mcp__(.+?)__(.+)$/.exec(tool)
  return match ? { server: match[1], name: match[2] } : { server: null, name: tool }
}

/** What happened, at a glance: a refusal or a failure shows as such, otherwise the kind of tool. */
function eventIcon(entry: ActivityEntry): LucideIcon {
  switch (entry.type) {
    case 'tool':
      if (entry.decision === 'denied' || entry.decision === 'blocked') return Ban
      if (entry.decision === 'invalid' || entry.isError) return TriangleAlert
      return TOOL_ICONS[entry.tool] ?? (entry.tool.startsWith('mcp__') ? Plug : Wrench)
    case 'run':
      if (entry.phase === 'start') return Activity
      return entry.outcome === 'completed' ? CircleCheck : entry.outcome === 'error' ? CircleX : CircleStop
    case 'compact':
      return FoldVertical
    case 'revert':
      return Undo2
    case 'check':
      return entry.passed ? ShieldCheck : ShieldX
    default:
      return Activity
  }
}

function dayLabel(at: number): string {
  const date = new Date(at)
  const today = new Date()
  const days = Math.round(
    (new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()) / DAY_MS
  )
  if (days === 0) return 'Hoje'
  if (days === 1) return 'Ontem'
  return date.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', ...(date.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) })
}

/** The times on the timeline carry no date, so each day gets its own heading. */
function byDay(events: TimelineEvent[]): { key: string; label: string; events: { event: TimelineEvent; index: number }[] }[] {
  const days: { key: string; label: string; events: { event: TimelineEvent; index: number }[] }[] = []
  events.forEach((event, index) => {
    const date = new Date(event.item.at)
    const day = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
    const last = days.at(-1)
    if (last?.key.startsWith(`${day}#`)) last.events.push({ event, index })
    else days.push({ key: `${day}#${days.length}`, label: dayLabel(event.item.at), events: [{ event, index }] })
  })
  return days
}

/** "~US$ 1,30" with the currency set smaller, so the amount leads. */
function Amount({ text }: { text: string }) {
  const match = /^(\D+?)\s*(\d[\s\S]*)$/.exec(text)
  if (!match) return <>{text}</>
  return (
    <>
      <span className="activity-hero-unit">{match[1]}</span> {match[2]}
    </>
  )
}

function Meter({ label, title, part, whole, suffix }: { label: string; title?: string; part: number; whole: number; suffix: string }) {
  return (
    <div className="activity-meter">
      <dt title={title}>{label}</dt>
      <dd>
        <strong>{share(part, whole)}</strong> {suffix}
      </dd>
      <dd className="activity-track" aria-hidden>
        <span style={{ width: fill(part, whole) }} />
      </dd>
    </div>
  )
}

function Stat({ label, value, note, noteTone, tone }: { label: string; value: number; note?: string; noteTone?: 'warn'; tone?: 'bad' }) {
  return (
    <div className={`activity-stat${tone ? ` tone-${tone}` : ''}${value === 0 ? ' zero' : ''}`}>
      <dt>{label}</dt>
      <dd className="activity-stat-value">{formatCount(value)}</dd>
      {note && <dd className={`activity-stat-note${noteTone ? ` tone-${noteTone}` : ''}`}>{note}</dd>}
    </div>
  )
}

function SectionHead({ id, title, count }: { id: string; title: string; count?: number }) {
  return (
    <div className="activity-section-head">
      <h3 id={id}>{title}</h3>
      {count !== undefined && <span className="activity-count">{formatCount(count)}</span>}
    </div>
  )
}

/**
 * The tool's own name leads; its MCP server and an automatic decision stay in the text (read aloud,
 * copied) but off screen, where the plug icon marks MCP and only decisions worth a look get a badge.
 */
function ToolTitle({ entry }: { entry: ToolEntry }) {
  const { server, name } = toolParts(entry.tool)
  const refused = entry.decision === 'denied' || entry.decision === 'blocked' || entry.decision === 'invalid'
  return (
    <span className="activity-event-title">
      <span className="activity-event-name code" title={entry.tool}>
        {server && <span className="visually-hidden">{server} · </span>}
        {name}
      </span>
      {entry.decision === 'auto' ? (
        <span className="visually-hidden">{` · ${DECISION_LABELS.auto}`}</span>
      ) : (
        <>
          <span className="visually-hidden">{' · '}</span>
          <span className="activity-badge" data-decision={entry.decision}>{DECISION_LABELS[entry.decision]}</span>
        </>
      )}
      {entry.isError && !refused && (
        <>
          <span className="visually-hidden">{' · '}</span>
          <span className="activity-badge" data-tone="warn">erro</span>
        </>
      )}
    </span>
  )
}

function EventRow({ entry, item }: TimelineEvent) {
  const Icon = eventIcon(entry)
  const detail = entry.type === 'run' && entry.phase === 'end' ? formatElapsed(entry.durationMs) : item.detail
  const code = entry.type === 'tool' || entry.type === 'check'
  return (
    <li className={`activity-event tone-${item.tone}`}>
      <span className="activity-event-node" aria-hidden>
        <Icon size={12} strokeWidth={2} />
      </span>
      <div className="activity-event-body">
        <div className="activity-event-head">
          {entry.type === 'tool' ? (
            <ToolTitle entry={entry} />
          ) : (
            <span className="activity-event-title">
              <span className="activity-event-name">{item.label}</span>
            </span>
          )}
          <time className="activity-time" dateTime={new Date(item.at).toISOString()}>{time(item.at)}</time>
        </div>
        {detail && <span className={`activity-detail${code ? ' code' : ''}`} title={detail}>{detail}</span>}
      </div>
    </li>
  )
}

/** What the agent did in this conversation, from the activity log: decisions, files, and cost by model. */
export function ActivityTab({ threadId, running, refreshKey, models }: Props) {
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null)
  const [onlyAttention, setOnlyAttention] = useState(false)
  const costId = useId()
  const modelsId = useId()
  const toolsId = useId()
  const timelineId = useId()

  useEffect(() => {
    setEntries(null)
  }, [threadId])
  useEffect(() => {
    let cancelled = false
    void api.activity.list(threadId).then((list) => { if (!cancelled) setEntries(list) }).catch(() => { if (!cancelled) setEntries([]) })
    return () => { cancelled = true }
  }, [threadId, running, refreshKey])

  const summary = useMemo(() => summarizeActivity(entries ?? [], models), [entries, models])
  const timeline = useMemo(
    () => (entries ?? []).flatMap((entry): TimelineEvent[] => { const item = describeEntry(entry); return item ? [{ entry, item }] : [] }).reverse(),
    [entries]
  )

  if (entries === null) return <p className="panel-empty">Carregando…</p>
  if (entries.length === 0) {
    return (
      <div className="activity-empty">
        <span className="activity-empty-icon" aria-hidden>
          <Activity size={16} />
        </span>
        <p className="activity-empty-title">Nada registrado nesta conversa ainda.</p>
        <p>Conversas anteriores a este recurso não têm registro.</p>
      </div>
    )
  }

  const shown = (onlyAttention ? timeline.filter(({ item }) => item.attention) : timeline).slice(0, TIMELINE_LIMIT)
  const { tools, files, cache } = summary
  const approved = tools.byDecision.approved + tools.byDecision['approved-always']
  const refused = tools.byDecision.denied + tools.byDecision.blocked
  const causes = (Object.entries(cache.byCause) as [CacheLossCause, number][])
    .filter(([, count]) => count > 0)
    .map(([cause, count]) => `${count} por ${CACHE_CAUSE_LABELS[cause]}`)
    .join(' · ')
  const decisions = (Object.entries(tools.byDecision) as [ToolDecision, number][]).filter(([, count]) => count > 0)
  const busiest = tools.byTool[0]?.count ?? 0
  // With one model, a bar of its share is always full and says nothing.
  const compareModels = summary.models.length > 1 && summary.cost > 0

  return (
    <div className="activity" aria-label="Atividade da conversa">
      <section className="activity-hero" aria-labelledby={costId}>
        <div className="activity-hero-head">
          <span className="activity-hero-icon" aria-hidden>
            <CircleDollarSign size={13} />
          </span>
          <h3 id={costId}>Custo estimado</h3>
          {!summary.costComplete && (
            <span className="activity-badge" data-tone="warn" title="Há respostas de modelos sem preço conhecido, que ficam fora da soma.">
              parcial
            </span>
          )}
        </div>
        <p className="activity-hero-value">
          <Amount text={formatEstimatedUsd(summary.cost)} />
        </p>
        {(summary.cost > 0 || cache.read > 0 || summary.reasoning.output > 0) && (
          <dl className="activity-meters">
            {summary.cost > 0 && <Meter label="Custo da saída" title="Inclui o raciocínio do modelo" part={summary.outputCost} whole={summary.cost} suffix="do total" />}
            {summary.reasoning.output > 0 && (
              <Meter label="Raciocínio" title="Tokens que o modelo usou para pensar, cobrados como saída. Uma força menor costuma reduzir esta parte. Só entram provedores que informam esse número." part={summary.reasoning.tokens} whole={summary.reasoning.output} suffix="da saída" />
            )}
            {cache.read > 0 && <Meter label="Lido do cache" part={cache.read} whole={cache.input} suffix="da entrada" />}
          </dl>
        )}
        {cache.lost > 0 && (
          <div className="activity-callout">
            <TriangleAlert size={13} aria-hidden />
            <div>
              <p className="activity-callout-title">
                Cache perdido em {cache.lost} {cache.lost === 1 ? 'resposta' : 'respostas'}
              </p>
              <p>
                {formatTokens(cache.tokens)} tokens sem cache
                {cache.extraCost !== null && cache.extraCost > 0 && (
                  <>
                    {' · '}
                    <span className="activity-nowrap">{formatEstimatedUsd(cache.extraCost)} a mais</span>
                  </>
                )}
              </p>
              <p className="activity-callout-note">{causes}.</p>
            </div>
          </div>
        )}
      </section>

      <dl className="activity-stats" aria-label="Resumo">
        <Stat label="Execuções" value={summary.runs} />
        <Stat label="Respostas do modelo" value={summary.turns} />
        <Stat label="Ferramentas usadas" value={tools.total} note={tools.errors > 0 ? `${tools.errors} com erro` : undefined} noteTone="warn" />
        <Stat
          label="Arquivos alterados"
          value={files.changed}
          note={files.reverted > 0 ? `${files.reverted} ${files.reverted === 1 ? 'desfeita' : 'desfeitas'}` : undefined}
        />
        <Stat label="Aprovadas por você" value={approved} />
        <Stat label="Negadas ou bloqueadas" value={refused} tone={refused > 0 ? 'bad' : undefined} />
        {summary.compactions > 0 && <Stat label="Compactações" value={summary.compactions} />}
      </dl>

      {summary.models.length > 0 && (
        <section>
          <SectionHead id={modelsId} title="Por modelo" />
          <ul className="activity-card activity-models" aria-labelledby={modelsId}>
            {summary.models.map((row) => (
              <li key={modelKey(row.model)}>
                <span className="activity-model-name" title={row.model.id}>{modelLabel(row.model, models)}</span>
                <span className={`activity-model-cost${row.cost === null ? ' unpriced' : ''}`}>
                  {row.cost === null ? 'sem preço' : formatEstimatedUsd(row.cost)}
                </span>
                <span className="activity-model-meta">
                  {formatTokens(row.input)} entrada · {formatTokens(row.output)} saída
                </span>
                <span className="activity-model-meta end">
                  {formatCount(row.turns)} {row.turns === 1 ? 'resposta' : 'respostas'}
                </span>
                {compareModels && row.cost !== null && (
                  <span className="activity-model-bar" aria-hidden>
                    <span style={{ width: fill(row.cost, summary.cost) }} />
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {tools.byTool.length > 0 && (
        <section aria-labelledby={toolsId}>
          <SectionHead id={toolsId} title="Ferramentas" />
          <div className="activity-card">
            <div className="activity-decisions">
              <div className="activity-decision-bar" aria-hidden>
                {decisions.map(([decision, count]) => (
                  <span key={decision} data-decision={decision} style={{ flexGrow: count }} />
                ))}
              </div>
              <ul className="activity-legend" aria-label="Decisões">
                {decisions.map(([decision, count]) => (
                  <li key={decision} data-decision={decision}>
                    <span className="activity-dot" aria-hidden />
                    <strong>{formatCount(count)}</strong> {DECISION_LABELS[decision]}
                  </li>
                ))}
              </ul>
            </div>
            <ul className="activity-tools">
              {tools.byTool.map(({ tool, count }) => {
                const { server, name } = toolParts(tool)
                return (
                  <li key={tool}>
                    <span className="activity-tool-name" title={tool}>
                      {server && <span className="activity-tool-server">{server} · </span>}
                      {name}
                    </span>
                    <span className="activity-tool-bar" aria-hidden>
                      <span style={{ width: fill(count, busiest) }} />
                    </span>
                    <span className="activity-tool-count">{formatCount(count)}</span>
                  </li>
                )
              })}
            </ul>
          </div>
        </section>
      )}

      <section aria-labelledby={timelineId}>
        <SectionHead id={timelineId} title="Linha do tempo" count={timeline.length} />
        <label className="activity-switch">
          <input type="checkbox" role="switch" checked={onlyAttention} onChange={(event) => setOnlyAttention(event.target.checked)} />
          Só negadas, bloqueadas e erros
        </label>
        {shown.length === 0 ? (
          <p className="activity-quiet">{onlyAttention ? 'Nenhuma chamada negada, bloqueada ou com erro.' : 'Nada para mostrar.'}</p>
        ) : (
          <div className="activity-timeline">
            {byDay(shown).map((day) => (
              <div key={day.key} className="activity-day">
                <h4 className="activity-day-label">
                  <span>{day.label}</span>
                </h4>
                <ol className="activity-events">
                  {day.events.map(({ event, index }) => (
                    <EventRow key={`${event.item.at}-${index}`} entry={event.entry} item={event.item} />
                  ))}
                </ol>
              </div>
            ))}
          </div>
        )}
        {timeline.length > TIMELINE_LIMIT && !onlyAttention && <p className="activity-note">Mostrando os {TIMELINE_LIMIT} mais recentes.</p>}
      </section>

      <p className="activity-privacy">
        <Lock size={12} aria-hidden />
        Fica só neste computador e não inclui o conteúdo dos arquivos nem dos comandos longos.
      </p>
    </div>
  )
}
