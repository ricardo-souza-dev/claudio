import { useEffect, useMemo, useState } from 'react'
import { CACHE_CAUSE_LABELS, DECISION_LABELS, describeEntry, summarizeActivity, type ActivityEntry, type CacheLossCause } from '../../shared/activity'
import { modelKey, type ModelInfo } from '../../shared/types'
import { formatEstimatedUsd, formatTokens, modelLabel, shortToolName } from './format'
import { api } from './store'

const TIMELINE_LIMIT = 150

const time = (at: number): string => new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const share = (part: number, whole: number): string => {
  const fraction = whole > 0 ? part / whole : 0
  return fraction > 0 && fraction < 0.01 ? '<1%' : `${Math.round(fraction * 100)}%`
}

interface Props {
  threadId: string
  running: boolean
  refreshKey: number
  models: ModelInfo[]
}

/** What the agent did in this conversation, from the activity log: decisions, files, and cost by model. */
export function ActivityTab({ threadId, running, refreshKey, models }: Props) {
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null)
  const [onlyAttention, setOnlyAttention] = useState(false)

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
    () => (entries ?? []).flatMap((entry) => { const item = describeEntry(entry); return item ? [item] : [] }).reverse(),
    [entries]
  )

  if (entries === null) return <p className="panel-empty">Carregando…</p>
  if (entries.length === 0) {
    return <p className="panel-empty">Nada registrado nesta conversa ainda. Conversas anteriores a este recurso não têm registro.</p>
  }

  const shown = (onlyAttention ? timeline.filter((item) => item.attention) : timeline).slice(0, TIMELINE_LIMIT)
  const { tools, files, cache } = summary
  const refused = tools.byDecision.denied + tools.byDecision.blocked
  const causes = (Object.entries(cache.byCause) as [CacheLossCause, number][])
    .filter(([, count]) => count > 0)
    .map(([cause, count]) => `${count} por ${CACHE_CAUSE_LABELS[cause]}`)
    .join(' · ')

  return (
    <div className="activity" aria-label="Atividade da conversa">
      <section>
        <h3 className="activity-heading">Resumo</h3>
        <dl className="activity-grid">
          <dt>Execuções</dt><dd>{summary.runs}</dd>
          <dt>Respostas do modelo</dt><dd>{summary.turns}</dd>
          <dt>Ferramentas usadas</dt><dd>{tools.total}{tools.errors > 0 ? ` (${tools.errors} com erro)` : ''}</dd>
          <dt>Aprovadas por você</dt><dd>{tools.byDecision.approved + tools.byDecision['approved-always']}</dd>
          <dt>Negadas ou bloqueadas</dt><dd>{refused}</dd>
          <dt>Arquivos alterados</dt><dd>{files.changed}{files.reverted > 0 ? ` (${files.reverted} desfeitas)` : ''}</dd>
          {summary.compactions > 0 && (<><dt>Compactações</dt><dd>{summary.compactions}</dd></>)}
          <dt>Custo estimado</dt><dd>{formatEstimatedUsd(summary.cost)}{summary.costComplete ? '' : ' (parcial)'}</dd>
          {summary.cost > 0 && (<><dt title="Inclui o raciocínio do modelo">Custo da saída</dt><dd>{share(summary.outputCost, summary.cost)} do total</dd></>)}
          {cache.read > 0 && (<><dt>Lido do cache</dt><dd>{share(cache.read, cache.input)} da entrada</dd></>)}
          {cache.lost > 0 && (
            <>
              <dt>Cache perdido</dt>
              <dd>
                {cache.lost} {cache.lost === 1 ? 'resposta' : 'respostas'} · {formatTokens(cache.tokens)} tokens sem cache
                {cache.extraCost !== null && cache.extraCost > 0 ? ` · ${formatEstimatedUsd(cache.extraCost)} a mais` : ''}
              </dd>
            </>
          )}
        </dl>
        {cache.lost > 0 && <p className="activity-note">{causes}.</p>}
      </section>

      {summary.models.length > 0 && (
        <section>
          <h3 className="activity-heading">Por modelo</h3>
          <table className="activity-table">
            <thead><tr><th>Modelo</th><th>Respostas</th><th>Tokens</th><th>Custo</th></tr></thead>
            <tbody>
              {summary.models.map((row) => (
                <tr key={modelKey(row.model)}>
                  <td title={row.model.id}>{modelLabel(row.model, models)}</td>
                  <td>{row.turns}</td>
                  <td>{formatTokens(row.input)} ↓ {formatTokens(row.output)} ↑</td>
                  <td>{row.cost === null ? 'sem preço' : formatEstimatedUsd(row.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {tools.byTool.length > 0 && (
        <section>
          <h3 className="activity-heading">Ferramentas</h3>
          <ul className="activity-tools">
            {tools.byTool.map(({ tool, count }) => <li key={tool}><span>{shortToolName(tool)}</span><span>{count}</span></li>)}
          </ul>
          <p className="activity-note">
            {Object.entries(tools.byDecision).filter(([, count]) => count > 0).map(([decision, count]) => `${count} ${DECISION_LABELS[decision as keyof typeof DECISION_LABELS]}`).join(' · ')}
          </p>
        </section>
      )}

      <section>
        <div className="activity-timeline-head">
          <h3 className="activity-heading">Linha do tempo</h3>
          <label className="activity-filter">
            <input type="checkbox" checked={onlyAttention} onChange={(event) => setOnlyAttention(event.target.checked)} />
            Só negadas, bloqueadas e erros
          </label>
        </div>
        {shown.length === 0 ? (
          <p className="panel-empty">Nada para mostrar.</p>
        ) : (
          <ol className="activity-timeline">
            {shown.map((item, index) => (
              <li key={`${item.at}-${index}`} className={`tone-${item.tone}`}>
                <span className="activity-time">{time(item.at)}</span>
                <span className="activity-label">{item.label}</span>
                {item.detail && <span className="activity-detail" title={item.detail}>{item.detail}</span>}
              </li>
            ))}
          </ol>
        )}
        {timeline.length > TIMELINE_LIMIT && !onlyAttention && <p className="activity-note">Mostrando os {TIMELINE_LIMIT} mais recentes.</p>}
      </section>

      <p className="activity-note">Fica só neste computador e não inclui o conteúdo dos arquivos nem dos comandos longos.</p>
    </div>
  )
}
