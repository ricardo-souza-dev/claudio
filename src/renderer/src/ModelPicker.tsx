import { Check, RefreshCw, Search, Sparkles } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { chooseAutoModel, contextFit, unfitReason, type TaskInfo } from '../../shared/auto-model'
import { formatParameters, modelGuide, TIER_LABELS, type ModelGuide } from '../../shared/model-guide'
import { modelKey, type ModelInfo, type ModelListing, type ModelRef } from '../../shared/types'
import { formatTokens } from './format'

interface ModelPickerProps {
  listing: ModelListing
  loading: boolean
  title: string
  current: ModelRef | null
  /** The model already writing this conversation, which is costly to step down from. */
  inConversation: ModelRef | null
  /** The message being written and the conversation so far, which recommendations and fit are for. */
  task: TaskInfo
  /** Present when Claudio may choose the model by itself, for each message. */
  auto?: { on: boolean; profile: 'economy' | 'balanced' | 'performance'; onSelect(): void }
  onSelect(model: ModelRef): void
  onRefresh(): void
  onClose(): void
  onOpenSettings(): void
}

function groupByProvider(models: ModelInfo[]): { name: string; models: ModelInfo[] }[] {
  const groups = new Map<string, { name: string; models: ModelInfo[] }>()
  for (const model of models) {
    const group = groups.get(model.provider) ?? { name: model.providerName, models: [] }
    group.models.push(model)
    groups.set(model.provider, group)
  }
  return [...groups.values()]
}

const NEAR_LIMIT_FRACTION = 0.75

function FitWarning({ model, task }: { model: ModelInfo; task: TaskInfo }) {
  const fit = contextFit(model, task)
  if (!fit || fit.fraction < NEAR_LIMIT_FRACTION) return null
  return (
    <span className="picker-warn" title="A conversa já usa quase todo o contexto deste modelo">
      perto do limite ({formatTokens(Math.max(fit.remaining, 0))} de espaço)
    </span>
  )
}

/** Next to the name: who makes the model and its size, or the id when Claudio knows nothing more. */
function metaOf(model: ModelInfo, guide: ModelGuide | null): string | null {
  if (guide) return `${guide.maker} · ${formatParameters(guide.parameters)}`
  return model.label !== model.id ? model.id : null
}

/** The right-hand side of a row: why the model can't take this message, or the kind of work it suits. */
function Fit({ model, task, guide }: { model: ModelInfo; task: TaskInfo; guide: ModelGuide | null }) {
  const unfit = unfitReason(model, task)
  if (unfit) return <span className="picker-unfit">{unfit}</span>
  if (!guide) return <span />
  return <span className={`picker-tier ${guide.tier}`}>{TIER_LABELS[guide.tier]}</span>
}

export function ModelPicker({ listing, loading, title, current, inConversation, task, auto, onSelect, onRefresh, onClose, onOpenSettings }: ModelPickerProps) {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => input.current?.focus(), [])

  const filtered = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
    return listing.models.filter((model) => {
      const haystack = `${model.label} ${model.id} ${model.providerName} ${modelGuide(model.id)?.maker ?? ''}`.toLowerCase()
      return terms.every((term) => haystack.includes(term))
    })
  }, [listing.models, query])
  const groups = useMemo(() => groupByProvider(filtered), [filtered])
  // Rows are numbered in display order, so the arrow keys follow what is on screen.
  const ordered = useMemo(() => groups.flatMap((group) => group.models), [groups])
  const currentKey = current ? modelKey(current) : null

  const recommendation = useMemo(() => {
    const choice = chooseAutoModel(listing.models, task, inConversation, { profile: auto?.profile })
    const model = choice && listing.models.find((entry) => modelKey(entry) === modelKey(choice.model))
    return choice && model ? { model, reason: choice.reason } : null
  }, [listing.models, task, inConversation, auto?.profile])

  useEffect(() => setCursor(0), [query])
  useEffect(() => {
    list.current?.querySelector('.picker-row.cursor')?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const choose = (model: ModelInfo | undefined): void => {
    if (!model || unfitReason(model, task)) return
    onSelect({ provider: model.provider, id: model.id })
    onClose()
  }

  const errors = Object.entries(listing.errors)
  let row = -1

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="picker" role="dialog" aria-modal="true" aria-label={title}>
        <div className="picker-search">
          <Search size={15} aria-hidden />
          <input
            ref={input}
            value={query}
            placeholder={title}
            aria-label={title}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setCursor(Math.min(cursor + 1, ordered.length - 1))
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setCursor(Math.max(cursor - 1, 0))
              } else if (event.key === 'Enter') {
                event.preventDefault()
                choose(ordered[cursor])
              } else if (event.key === 'Escape') {
                event.preventDefault()
                onClose()
              }
            }}
          />
          <button className="icon-button" onClick={onRefresh} aria-label="Atualizar lista de modelos" title="Atualizar lista">
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
          </button>
        </div>

        {errors.map(([id, message]) => (
          <button className="picker-error" key={id} onClick={onOpenSettings}>
            {message.split('\n')[0]}
          </button>
        ))}

        {auto && !query && (
          <button
            className={`picker-auto${auto.on ? ' selected' : ''}`}
            onClick={() => {
              auto.onSelect()
              onClose()
            }}
          >
            <span className="picker-check" aria-hidden>
              {auto.on && <Check size={13} />}
            </span>
            <span className="picker-label">Automático</span>
            <span className="picker-meta">escolhe pela tarefa, pelo contexto e pelo preço, a cada mensagem</span>
          </button>
        )}

        {recommendation && !query && (
          <button className="picker-row picker-recommended" onClick={() => choose(recommendation.model)}>
            <span className="picker-check" aria-hidden>
              <Sparkles size={13} />
            </span>
            <span className="picker-name">
              <span className="picker-label">{recommendation.model.label}</span>
              <span className="picker-meta">recomendado: {recommendation.reason}</span>
              <FitWarning model={recommendation.model} task={task} />
            </span>
            <Fit model={recommendation.model} task={task} guide={modelGuide(recommendation.model.id)} />
          </button>
        )}

        <div className="picker-list" ref={list}>
          {groups.map((group) => (
            <div key={group.name}>
              <div className="picker-group">{group.name}</div>
              {group.models.map((model) => {
                row += 1
                const position = row
                const key = modelKey(model)
                const unfit = unfitReason(model, task)
                const guide = modelGuide(model.id)
                const meta = metaOf(model, guide)
                return (
                  <button
                    key={key}
                    title={model.id}
                    className={`picker-row${position === cursor ? ' cursor' : ''}${key === currentKey ? ' selected' : ''}${unfit ? ' unfit' : ''}`}
                    disabled={!!unfit}
                    onMouseMove={() => setCursor(position)}
                    onClick={() => choose(model)}
                  >
                    <span className="picker-check" aria-hidden>
                      {key === currentKey && !auto?.on && <Check size={13} />}
                    </span>
                    <span className="picker-name">
                      <span className="picker-label">{model.label}</span>
                      {meta && <span className="picker-meta">{meta}</span>}
                      <FitWarning model={model} task={task} />
                    </span>
                    <Fit model={model} task={task} guide={guide} />
                    {guide && <span className="picker-best">{guide.bestFor}</span>}
                  </button>
                )
              })}
            </div>
          ))}

          {ordered.length === 0 && (
            <div className="picker-empty">
              {listing.models.length === 0 ? (
                <>
                  <p>{loading ? 'Buscando modelos…' : 'Nenhum modelo conectado ainda.'}</p>
                  {!loading && (
                    <button className="button primary" onClick={onOpenSettings}>
                      Conectar um provedor
                    </button>
                  )}
                </>
              ) : (
                <p>Nenhum modelo com “{query}”.</p>
              )}
            </div>
          )}
        </div>

        <div className="picker-footer">
          <span>Empresa, uso indicado e parâmetros segundo os fabricantes.</span>
        </div>
      </div>
    </div>
  )
}
