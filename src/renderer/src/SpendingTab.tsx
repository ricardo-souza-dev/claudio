import { useEffect, useMemo, useState } from 'react'
import { comparePlan, spendByPeriod, spendByProject, spendByTask, startOf, totalOf, type Period, type Spend, type SpendData } from '../../shared/spending'
import type { ModelInfo, Preferences } from '../../shared/types'
import { formatEstimatedUsd, formatTokens } from './format'
import { api } from './store'

const PERIODS: [Period, string, number][] = [
  ['day', 'Dia', 14],
  ['week', 'Semana', 8],
  ['month', 'Mês', 6]
]

const TOP_TASKS = 8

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
function PlanComparison({ spent, prefs, onPrefs, now }: { spent: Spend; prefs: Preferences; onPrefs(patch: Partial<Preferences>): Promise<void> | void; now: number }) {
  const [text, setText] = useState(prefs.planUsd !== undefined ? String(prefs.planUsd) : '')
  const parsed = text.trim() === '' ? null : Number(text.replace(',', '.'))
  const valid = parsed === null || (Number.isFinite(parsed) && parsed >= 0)
  const plan = prefs.planUsd
  const comparison = plan !== undefined && plan > 0 ? comparePlan(spent.cost, plan, now) : null
  return (
    <>
      <h3>Seu plano mensal</h3>
      <p className="hint">Informe quanto você paga hoje por mês (em dólares) para comparar com o que o uso deste mês custaria pela API.</p>
      <div className="plan-compare-form">
        <label className="field">
          <span>Plano, em US$ por mês</span>
          <input inputMode="decimal" value={text} placeholder="ex.: 100" onChange={(event) => setText(event.target.value)} />
        </label>
        <button
          className="button"
          disabled={!valid || (parsed ?? undefined) === plan}
          onClick={() => void onPrefs({ planUsd: parsed === null || parsed === 0 ? undefined : parsed })}
        >
          Salvar plano
        </button>
      </div>
      {!valid && <p className="result failed">Informe um valor maior ou igual a zero.</p>}
      {comparison && (
        <dl className="activity-grid" aria-label="Comparação com o plano">
          <dt>Uso deste mês pela API</dt><dd>{cost(spent)}</dd>
          {comparison.projected !== null && (<><dt>No ritmo atual, até o fim do mês</dt><dd>{formatEstimatedUsd(comparison.projected)}</dd></>)}
          <dt>Seu plano</dt><dd>{formatEstimatedUsd(comparison.plan)}</dd>
          <dt>Resultado</dt>
          <dd>
            {comparison.difference > 0
              ? `A API custaria ${formatEstimatedUsd(comparison.difference)} a mais${comparison.projected === null ? ' (só o gasto até agora)' : ''}.`
              : `A API custaria ${formatEstimatedUsd(-comparison.difference)} a menos${comparison.projected === null ? ' até agora; ainda é cedo para projetar o mês' : ''}.`}
          </dd>
        </dl>
      )}
      {comparison && spent.unpriced > 0 && <p className="hint">Há respostas de modelos sem preço, então o uso pela API está subestimado.</p>}
    </>
  )
}

export function SpendingTab({ models, prefs, onPrefs }: { models: ModelInfo[]; prefs: Preferences; onPrefs(patch: Partial<Preferences>): Promise<void> | void }) {
  const [data, setData] = useState<SpendData | null>(null)
  const [period, setPeriod] = useState<Period>('day')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    void api.spending.list().then(setData).catch(() => setFailed(true))
  }, [])

  const now = Date.now()
  const [, , count] = PERIODS.find(([id]) => id === period)!
  const buckets = useMemo(() => spendByPeriod(data?.records ?? [], models, period, now, count), [data, models, period, count, now])
  const since = buckets.at(-1)!.start
  const projects = useMemo(() => spendByProject(data?.records ?? [], models, since), [data, models, since])
  const tasks = useMemo(() => (data ? spendByTask(data, models, since, TOP_TASKS) : null), [data, models, since])
  const thisMonth = useMemo(() => spendByPeriod(data?.records ?? [], models, 'month', now, 1)[0], [data, models, now])
  const total = totalOf(buckets)

  if (failed) return <p className="result failed">Não foi possível ler as conversas salvas.</p>
  if (!data || !tasks) return <p className="panel-empty">Carregando…</p>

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
      <h3>Tarefas mais caras, no mesmo intervalo</h3>
      {tasks.count === 0 ? (
        <p className="hint">Nenhuma tarefa neste intervalo.</p>
      ) : (
        <>
          <p className="hint">
            {tasks.count} {tasks.count === 1 ? 'tarefa' : 'tarefas'}; cada pedido seu soma todas as respostas e chamadas de ferramenta até a sua próxima mensagem.
            {tasks.average !== null && ` Custo médio por tarefa: ${formatEstimatedUsd(tasks.average)}.`}
          </p>
          <table className="spend-table" aria-label="Tarefas mais caras">
            <tbody>
              {tasks.top.map((item) => (
                <tr key={item.task.id}>
                  <th scope="row" title={`${item.task.title}: ${item.task.text}`}>{item.task.text || '(sem texto)'}</th>
                  <td>{item.responses} resp.</td>
                  <td>{new Date(item.task.at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}</td>
                  <td className="spend-cost">{cost(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <PlanComparison spent={thisMonth} prefs={prefs} onPrefs={onPrefs} now={now} />
      {total.unpriced > 0 && <p className="hint">“Parcial”: {total.unpriced} respostas são de modelos sem preço conhecido. Informe o preço em Custos para incluí-las.</p>}
    </>
  )
}
