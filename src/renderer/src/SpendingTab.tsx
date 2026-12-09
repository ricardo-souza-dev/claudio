import { useEffect, useMemo, useState } from 'react'
import { comparePlan, spendByPeriod, spendByProject, spendByTask, startOf, totalOf, type Period, type Spend, type SpendBucket, type SpendData } from '../../shared/spending'
import type { ModelInfo, Preferences } from '../../shared/types'
import { formatEstimatedUsd, formatTokens } from './format'
import { api } from './store'

const PERIODS: [Period, string, number][] = [
  ['day', 'Dia', 14],
  ['week', 'Semana', 8],
  ['month', 'Mês', 6]
]

/** How the summary names the range and the average, per period. */
const RANGE: Record<Period, { range: string; per: string; empty: [string, string] }> = {
  day: { range: 'Últimos 14 dias', per: 'por dia com uso', empty: ['dia sem uso', 'dias sem uso'] },
  week: { range: 'Últimas 8 semanas', per: 'por semana com uso', empty: ['semana sem uso', 'semanas sem uso'] },
  month: { range: 'Últimos 6 meses', per: 'por mês com uso', empty: ['mês sem uso', 'meses sem uso'] }
}

const TOP_TASKS = 8

const BASENAME = /[^\\/]+(?=[\\/]*$)/

function cost(spend: Spend): string {
  const text = spend.responses === 0 ? '—' : formatEstimatedUsd(spend.cost)
  return spend.unpriced > 0 ? `${text} (parcial)` : text
}

/** A share from 0 to 100 for the bars; a tiny nonzero value still shows a sliver. */
function share(value: number, max: number): number {
  if (max <= 0 || value <= 0) return 0
  return Math.max(2, Math.round((value / max) * 100))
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

/** The short label under each bar of the chart. */
function tickLabel(start: number, period: Period): string {
  const date = new Date(start)
  if (period === 'month') return date.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: period === 'week' ? '2-digit' : undefined })
}

/** One column per period, oldest on the left. The table below carries the same numbers for screen readers. */
function SpendChart({ buckets, period }: { buckets: SpendBucket[]; period: Period }) {
  const ordered = [...buckets].reverse()
  // Without prices the cost is zero everywhere; tokens still show where the work went.
  const byCost = ordered.some((bucket) => bucket.cost > 0)
  const value = (bucket: Spend): number => (byCost ? bucket.cost : bucket.input + bucket.output)
  const max = Math.max(0, ...ordered.map(value))
  return (
    <div className="spend-chart" aria-hidden>
      {ordered.map((bucket, index) => {
        const current = index === ordered.length - 1
        return (
          <div key={bucket.start} className={`spend-bar ${current ? 'current' : ''} ${bucket.responses === 0 ? 'empty' : ''}`} title={`${periodLabel(bucket.start, period)}: ${cost(bucket)} · ${bucket.responses} resp.`}>
            <span className="spend-bar-track"><span className="spend-bar-fill" style={{ height: `${share(value(bucket), max)}%` }} /></span>
            <small>{current && period === 'day' ? 'hoje' : tickLabel(bucket.start, period)}</small>
          </div>
        )
      })}
    </div>
  )
}

function PlanComparison({ spent, prefs, onPrefs, now }: { spent: Spend; prefs: Preferences; onPrefs(patch: Partial<Preferences>): Promise<void> | void; now: number }) {
  const [text, setText] = useState(prefs.planUsd !== undefined ? String(prefs.planUsd) : '')
  const parsed = text.trim() === '' ? null : Number(text.replace(',', '.'))
  const valid = parsed === null || (Number.isFinite(parsed) && parsed >= 0)
  const plan = prefs.planUsd
  const comparison = plan !== undefined && plan > 0 ? comparePlan(spent.cost, plan, now) : null
  const scale = comparison ? Math.max(comparison.plan, comparison.projected ?? 0, comparison.spent) : 0
  const over = comparison !== null && comparison.difference > 0
  return (
    <section className="spend-section spend-plan">
      <div className="spend-section-head">
        <h3>Seu plano mensal</h3>
      </div>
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
        <>
          <div className="plan-meter" aria-hidden>
            <span className="plan-meter-projected" style={{ width: `${share(comparison.projected ?? 0, scale)}%` }} />
            <span className={`plan-meter-spent ${over ? 'over' : ''}`} style={{ width: `${share(comparison.spent, scale)}%` }} />
            <span className="plan-meter-mark" style={{ left: `${share(comparison.plan, scale)}%` }}><small>plano</small></span>
          </div>
          <dl className="activity-grid plan-grid" aria-label="Comparação com o plano">
            <dt>Uso deste mês pela API</dt><dd>{cost(spent)}</dd>
            {comparison.projected !== null && (<><dt>No ritmo atual, até o fim do mês</dt><dd>{formatEstimatedUsd(comparison.projected)}</dd></>)}
            <dt>Seu plano</dt><dd>{formatEstimatedUsd(comparison.plan)}</dd>
            <dt>Resultado</dt>
            <dd className={over ? 'plan-over' : 'plan-under'}>
              {comparison.difference > 0
                ? `A API custaria ${formatEstimatedUsd(comparison.difference)} a mais${comparison.projected === null ? ' (só o gasto até agora)' : ''}.`
                : `A API custaria ${formatEstimatedUsd(-comparison.difference)} a menos${comparison.projected === null ? ' até agora; ainda é cedo para projetar o mês' : ''}.`}
            </dd>
          </dl>
        </>
      )}
      {comparison && spent.unpriced > 0 && <p className="hint">Há respostas de modelos sem preço, então o uso pela API está subestimado.</p>}
    </section>
  )
}

/** What was spent, from the saved conversations: by day, week or month, by project folder and by task. Shown at the top of Custos. */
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
  if (!data || !tasks) return <div className="spend-hero loading" aria-label="Carregando gastos" />

  const range = RANGE[period]
  // The current period always shows; empty older ones are already visible in the chart.
  const rows = buckets.filter((bucket, index) => index === 0 || bucket.responses > 0)
  const hidden = buckets.length - rows.length
  const used = buckets.filter((bucket) => bucket.responses > 0).length
  const maxRow = Math.max(0, ...rows.map((bucket) => bucket.cost))
  const projectTotal = projects.reduce((sum, project) => sum + project.cost, 0)
  const maxTask = Math.max(0, ...tasks.top.map((item) => item.cost))

  return (
    <div className="spending">
      <div className="spend-title">
        <div>
          <h3>Gastos</h3>
          <p className="hint">Estimativa a partir das conversas salvas neste computador.</p>
        </div>
        <div className="segmented" role="group" aria-label="Período">
          {PERIODS.map(([id, label]) => (
            <button key={id} className={period === id ? 'on' : ''} aria-pressed={period === id} onClick={() => setPeriod(id)}>{label}</button>
          ))}
        </div>
      </div>

      <section className="spend-hero" aria-label="Resumo do intervalo">
        <div className="spend-hero-top">
          <div>
            <span className="spend-label">{range.range}</span>
            <strong className="spend-amount">{total.responses === 0 ? 'US$ 0' : formatEstimatedUsd(total.cost)}</strong>
            {total.unpriced > 0 && <span className="spend-partial">parcial: {total.unpriced} resp. sem preço</span>}
          </div>
          <dl className="spend-stats">
            <div><dt>Respostas</dt><dd>{total.responses}</dd></div>
            <div><dt>Entrada</dt><dd>{formatTokens(total.input)}</dd></div>
            <div><dt>Saída</dt><dd>{formatTokens(total.output)}</dd></div>
            <div><dt>Média {range.per}</dt><dd>{used > 0 ? formatEstimatedUsd(total.cost / used) : '—'}</dd></div>
          </dl>
        </div>
        <SpendChart buckets={buckets} period={period} />
      </section>

      <section className="spend-section">
        <div className="spend-section-head">
          <h3>Por período</h3>
          {hidden > 0 && <span className="spend-aside">{hidden} {hidden === 1 ? range.empty[0] : range.empty[1]} {hidden === 1 ? 'oculto' : 'ocultos'}</span>}
        </div>
        <table className="spend-table" aria-label="Gastos por período">
          <tbody>
            {rows.map((bucket) => (
              <tr key={bucket.start}>
                <th scope="row">{periodLabel(bucket.start, period)}</th>
                <td className="spend-muted">{bucket.responses} resp.</td>
                <td className="spend-muted">{formatTokens(bucket.input)} entrada · {formatTokens(bucket.output)} saída</td>
                <td className="spend-cost">
                  <span className="spend-share" aria-hidden><span style={{ width: `${share(bucket.cost, maxRow)}%` }} /></span>
                  {cost(bucket)}
                </td>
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
      </section>

      <section className="spend-section">
        <div className="spend-section-head">
          <h3>Por projeto</h3>
          <span className="spend-aside">mesmo intervalo</span>
        </div>
        {projects.length === 0 ? (
          <p className="hint">Nenhuma resposta neste intervalo.</p>
        ) : (
          <table className="spend-table spend-ranked" aria-label="Gastos por projeto">
            <tbody>
              {projects.map((project) => {
                const percent = projectTotal > 0 ? Math.round((project.cost / projectTotal) * 100) : null
                return (
                  <tr key={project.workspace ?? ''}>
                    <th scope="row" title={project.workspace ?? undefined}>
                      <span className="spend-name">{project.workspace ? (BASENAME.exec(project.workspace)?.[0] ?? project.workspace) : 'Sem pasta'}</span>
                      <span className="spend-share wide" aria-hidden><span style={{ width: `${share(project.cost, projectTotal)}%` }} /></span>
                    </th>
                    <td className="spend-muted">{project.conversations} {project.conversations === 1 ? 'conversa' : 'conversas'}</td>
                    <td className="spend-muted">{project.responses} resp.</td>
                    <td className="spend-cost">{percent !== null && <span className="spend-percent">{percent}%</span>}{cost(project)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="spend-section">
        <div className="spend-section-head">
          <h3>Tarefas mais caras</h3>
          <span className="spend-aside">mesmo intervalo</span>
        </div>
        {tasks.count === 0 ? (
          <p className="hint">Nenhuma tarefa neste intervalo.</p>
        ) : (
          <>
            <p className="hint">
              {tasks.count} {tasks.count === 1 ? 'tarefa' : 'tarefas'}; cada pedido seu soma todas as respostas e chamadas de ferramenta até a sua próxima mensagem.
              {tasks.average !== null && ` Custo médio por tarefa: ${formatEstimatedUsd(tasks.average)}.`}
            </p>
            <table className="spend-table spend-ranked" aria-label="Tarefas mais caras">
              <tbody>
                {tasks.top.map((item, index) => (
                  <tr key={item.task.id}>
                    <th scope="row" title={item.task.deleted ? 'Conversa apagada: dela ficaram só a data e o custo' : `${item.task.title}: ${item.task.text}`}>
                      <span className="spend-rank" aria-hidden>{index + 1}</span>
                      <span className={`spend-name${item.task.deleted ? ' spend-deleted' : ''}`}>{item.task.deleted ? 'Conversa apagada' : item.task.text || '(sem texto)'}</span>
                      <span className="spend-share wide" aria-hidden><span style={{ width: `${share(item.cost, maxTask)}%` }} /></span>
                    </th>
                    <td className="spend-muted">{item.responses} resp.</td>
                    <td className="spend-muted">{new Date(item.task.at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}</td>
                    <td className="spend-cost">{cost(item)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <PlanComparison spent={thisMonth} prefs={prefs} onPrefs={onPrefs} now={now} />

      <p className="spend-footnote">
        Os preços de hoje (incluindo os que você digitou em Preços dos modelos, abaixo) são aplicados a respostas antigas. Não é uma fatura: confira no painel de cada provedor.
        {total.unpriced > 0 && ` “Parcial”: ${total.unpriced} respostas são de modelos sem preço conhecido. Informe o preço em Preços dos modelos, abaixo, para incluí-las.`}
      </p>
    </div>
  )
}
