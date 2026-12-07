import { useEffect, useMemo, useState } from 'react'
import { spendByPeriod, spendByProject, startOf, totalOf, type Period, type Spend, type SpendRecord } from '../../shared/spending'
import type { ModelInfo } from '../../shared/types'
import { formatEstimatedUsd, formatTokens } from './format'
import { api } from './store'

const PERIODS: [Period, string, number][] = [
  ['day', 'Dia', 14],
  ['week', 'Semana', 8],
  ['month', 'Mês', 6]
]

const BASENAME = /[^\\/]+(?=[\\/]*$)/

function cost(spend: Spend): string {
  const text = spend.responses === 0 ? '—' : formatEstimatedUsd(spend.cost)
  return spend.unpriced > 0 ? `${text} (parcial)` : text
}

function periodLabel(start: number, period: Period): string {
  const date = new Date(start)
  if (period === 'month') return date.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
  const day = date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
  if (period === 'week') return `Semana de ${day}`
  const today = startOf(Date.now(), 'day')
  if (start === today) return 'Hoje'
  return `${date.toLocaleDateString('pt-BR', { weekday: 'short' })} ${day}`
}

/** What was spent, from the saved conversations: by day, week or month, and by project folder. */
export function SpendingTab({ models }: { models: ModelInfo[] }) {
  const [records, setRecords] = useState<SpendRecord[] | null>(null)
  const [period, setPeriod] = useState<Period>('day')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    void api.spending.list().then(setRecords).catch(() => setFailed(true))
  }, [])

  const now = Date.now()
  const [, , count] = PERIODS.find(([id]) => id === period)!
  const buckets = useMemo(() => spendByPeriod(records ?? [], models, period, now, count), [records, models, period, count, now])
  const projects = useMemo(() => spendByProject(records ?? [], models, buckets.at(-1)!.start), [records, models, buckets])
  const total = totalOf(buckets)

  if (failed) return <p className="result failed">Não foi possível ler as conversas salvas.</p>
  if (!records) return <p className="panel-empty">Carregando…</p>

  return (
    <>
      <h2>Gastos</h2>
      <p className="lede">
        Estimativa a partir das conversas salvas neste computador, com os preços de hoje (incluindo os que você digitou) aplicados a respostas antigas. Não é uma fatura: confira no painel de cada provedor.
      </p>
      <div className="segmented" role="group" aria-label="Período">
        {PERIODS.map(([id, label]) => (
          <button key={id} className={period === id ? 'on' : ''} aria-pressed={period === id} onClick={() => setPeriod(id)}>{label}</button>
        ))}
      </div>
      <table className="spend-table" aria-label="Gastos por período">
        <tbody>
          {buckets.map((bucket) => (
            <tr key={bucket.start}>
              <th scope="row">{periodLabel(bucket.start, period)}</th>
              <td>{bucket.responses} resp.</td>
              <td>{formatTokens(bucket.input)} entrada · {formatTokens(bucket.output)} saída</td>
              <td className="spend-cost">{cost(bucket)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td>{total.responses} resp.</td>
            <td>{formatTokens(total.input)} entrada · {formatTokens(total.output)} saída</td>
            <td className="spend-cost">{cost(total)}</td>
          </tr>
        </tfoot>
      </table>

      <h3>Por projeto, no mesmo intervalo</h3>
      {projects.length === 0 ? (
        <p className="hint">Nenhuma resposta neste intervalo.</p>
      ) : (
        <table className="spend-table" aria-label="Gastos por projeto">
          <tbody>
            {projects.map((project) => (
              <tr key={project.workspace ?? ''}>
                <th scope="row" title={project.workspace ?? undefined}>{project.workspace ? (BASENAME.exec(project.workspace)?.[0] ?? project.workspace) : 'Sem pasta'}</th>
                <td>{project.conversations} {project.conversations === 1 ? 'conversa' : 'conversas'}</td>
                <td>{project.responses} resp.</td>
                <td className="spend-cost">{cost(project)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {total.unpriced > 0 && <p className="hint">“Parcial”: {total.unpriced} respostas são de modelos sem preço conhecido. Informe o preço em Custos para incluí-las.</p>}
    </>
  )
}
