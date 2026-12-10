import {
  ArrowDownToLine, CircleArrowUp, CircleCheck, CircleDashed, ExternalLink, Hand, Hourglass, Info, LoaderCircle, RefreshCw, RotateCcw, ShieldCheck, Sparkles, TriangleAlert,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { UpdateStatus } from '../../shared/types'
import { api } from './store'
import { remoteErrorMessage } from './format'

/** Where the installers and the update feed live (electron-builder.yml). */
const RELEASES_URL = 'https://github.com/ricardo-souza-dev/claudio/releases'

type Tone = 'ok' | 'new' | 'busy' | 'error' | 'muted'

const BADGES: Record<UpdateStatus['state'], { text: string; tone: Tone }> = {
  unavailable: { text: 'Só no app instalado', tone: 'muted' },
  idle: { text: 'Em dia', tone: 'ok' },
  checking: { text: 'Verificando', tone: 'busy' },
  available: { text: 'Nova versão', tone: 'new' },
  downloading: { text: 'Baixando', tone: 'busy' },
  downloaded: { text: 'Pronta para instalar', tone: 'new' },
  error: { text: 'Falhou', tone: 'error' }
}

const PROMISES = [
  { icon: Hand, title: 'Você decide quando', text: 'Baixar e instalar são cliques separados. Nada acontece sozinho.' },
  { icon: ShieldCheck, title: 'Nunca ao fechar', text: 'Fechar o Claudio não instala nem reinicia nada.' },
  { icon: Hourglass, title: 'Espera os agentes', text: 'A instalação é recusada enquanto alguma conversa estiver trabalhando.' }
]

const timeOf = (at: number): string => new Date(at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

/** The update status as the main process reports it, kept current by its events. */
function useUpdateStatus() {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const off = api.on((event) => { if (event.type === 'update') setStatus(event.status) })
    void api.updates.status().then(setStatus).catch(() => setError('Não foi possível consultar a versão.'))
    return off
  }, [])
  const run = async (action: () => Promise<unknown>) => {
    setError('')
    try { await action() } catch (failure) { setError(remoteErrorMessage(failure)) }
  }
  return { status, error, run }
}

interface CardView {
  /** Green when current, orange while a new version waits, red on failure. */
  tone: Tone
  icon: LucideIcon
  spin?: boolean
  title: string
  detail: string
}

/** What the sidebar card says in each state. "Em dia" only after the published version was really read. */
function cardView(status: UpdateStatus): CardView {
  const installed = `Claudio ${status.currentVersion}`
  const next = status.version ?? 'nova'
  switch (status.state) {
    case 'idle':
      return status.checkedAt
        ? { tone: 'ok', icon: CircleCheck, title: installed, detail: `Em dia · verificado às ${timeOf(status.checkedAt)}` }
        : { tone: 'muted', icon: CircleDashed, title: installed, detail: 'Ainda não verificado' }
    case 'checking':
      return { tone: 'busy', icon: LoaderCircle, spin: true, title: installed, detail: 'Procurando versão nova…' }
    case 'available':
      return { tone: 'new', icon: CircleArrowUp, title: `Versão ${next} disponível`, detail: `Você está na ${status.currentVersion}` }
    case 'downloading':
      return { tone: 'new', icon: ArrowDownToLine, title: `Baixando a versão ${next}`, detail: `${status.percent ?? 0}% · pode continuar trabalhando` }
    case 'downloaded':
      return { tone: 'new', icon: Sparkles, title: `Versão ${next} pronta`, detail: 'Termine as execuções e reinicie' }
    case 'error':
      return { tone: 'error', icon: TriangleAlert, title: installed, detail: 'Não foi possível atualizar' }
    case 'unavailable':
      return { tone: 'muted', icon: Info, title: installed, detail: 'Atualizações só no app instalado' }
  }
}

/**
 * The installed version and its updates, as a card at the foot of the sidebar, with the next step
 * at hand: check, download, or restart. The text opens the full view in Ajustes → Geral.
 */
export function VersionCard({ onOpen }: { onOpen(): void }) {
  const { status, error, run } = useUpdateStatus()
  if (!status) return null
  const view = cardView(status)
  const Icon = view.icon
  const canCheck = status.state === 'idle' || status.state === 'error'
  const percent = status.percent ?? 0
  const notes = status.version ? `${RELEASES_URL}/tag/v${status.version}` : null
  return (
    <section className="version-card" data-tone={view.tone} data-state={status.state} aria-label="Versão e atualizações">
      <div className="version-card-row">
        <span className="version-card-icon" aria-hidden>
          <Icon size={15} className={view.spin ? 'spin' : undefined} />
        </span>
        <button className="version-card-main" onClick={onOpen} aria-live="polite"
          title={status.state === 'error' && status.message ? status.message : 'Ver detalhes em Ajustes → Geral'}>
          <span className="version-card-title">{view.title}</span>
          <span className="version-card-detail">{view.detail}</span>
        </button>
        {canCheck && (
          <button className="version-card-check" aria-label="Verificar atualizações" onClick={() => void run(() => api.updates.check())}
            title={status.checkedAt ? `Verificado às ${timeOf(status.checkedAt)}. Verificar de novo` : 'Procurar uma versão nova agora'}>
            <RefreshCw size={13} aria-hidden />
          </button>
        )}
      </div>
      {status.state === 'downloading' && (
        <div className="version-card-progress" role="progressbar" aria-label="Download da atualização" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <span style={{ width: `${percent}%` }} />
        </div>
      )}
      {(status.state === 'available' || status.state === 'downloaded') && (
        <div className="version-card-actions">
          {status.state === 'available' ? (
            <button className="version-card-action" onClick={() => void run(() => api.updates.download())}>
              <ArrowDownToLine size={13} aria-hidden />Baixar atualização
            </button>
          ) : (
            <button className="version-card-action" onClick={() => void run(() => api.updates.install())}>
              <RotateCcw size={13} aria-hidden />Reiniciar e atualizar
            </button>
          )}
          {notes && (
            <button className="version-card-notes" aria-label={`Ver novidades da versão ${status.version}`} title="Ver novidades" onClick={() => void api.system.openExternal(notes)}>
              <ExternalLink size={13} aria-hidden />
            </button>
          )}
        </div>
      )}
      {error && <p className="version-card-alert" role="alert">{error}</p>}
    </section>
  )
}

/** A section of Ajustes → Geral, or a page of its own. */
export function Updates({ embedded = false }: { embedded?: boolean }) {
  const { status, error, run } = useUpdateStatus()

  return (
    <section className="update-settings" aria-label="Atualizações">
      {embedded ? <h3>Atualizações</h3> : <h2>Atualizações</h2>}
      <p className={embedded ? 'hint' : 'lede'}>O Claudio procura versões novas ao abrir e a cada seis horas, direto nas versões publicadas no GitHub.</p>
      {status ? <UpdateCard status={status} run={run} /> : !error && <div className="update-card loading" aria-hidden />}
      {error && <p className="update-alert" role="alert">{error}</p>}
      <ul className="update-promises">
        {PROMISES.map(({ icon: Icon, title, text }) => (
          <li key={title}>
            <span className="update-promise-icon"><Icon size={15} aria-hidden /></span>
            <span><strong>{title}</strong><small>{text}</small></span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function UpdateCard({ status, run }: { status: UpdateStatus; run(action: () => Promise<unknown>): Promise<void> }) {
  const badge = status.state === 'idle' && !status.checkedAt ? { text: 'Não verificada', tone: 'muted' as const } : BADGES[status.state]
  const incoming = ['available', 'downloading', 'downloaded'].includes(status.state)
  const percent = status.percent ?? 0
  const canCheck = ['idle', 'error', 'available'].includes(status.state)
  return (
    <div className={`update-card ${incoming ? 'incoming' : ''}`} data-state={status.state} aria-live="polite">
      <div className="update-head">
        <div>
          <span className="update-label">Versão instalada</span>
          <strong className="update-version">Claudio {status.currentVersion}</strong>
        </div>
        <span className={`update-badge ${badge.tone}`}>
          <span className="update-badge-dot" aria-hidden />
          {status.state === 'downloading' ? `${badge.text} ${percent}%` : badge.text}
        </span>
      </div>

      {incoming && (
        <ol className="update-path" aria-label="Caminho da atualização">
          <li className="from">
            <span className="update-node" aria-hidden />
            <span className="update-step"><small>Agora</small>{status.currentVersion}</span>
          </li>
          <li className={`to ${status.state === 'downloading' ? 'working' : ''}`}>
            <span className="update-node" aria-hidden />
            <span className="update-step"><small>{status.state === 'downloaded' ? 'Baixada' : 'Disponível'}</small>{status.version ?? 'nova versão'}</span>
            {status.version && (
              <a
                className="field-link update-notes"
                href={`${RELEASES_URL}/tag/v${status.version}`}
                onClick={(event) => {
                  event.preventDefault()
                  void api.system.openExternal(`${RELEASES_URL}/tag/v${status.version}`)
                }}
              >
                Ver novidades <ExternalLink size={11} aria-hidden />
              </a>
            )}
          </li>
        </ol>
      )}

      {status.state === 'downloading' && (
        <div className="update-progress" role="progressbar" aria-label="Download da atualização" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <span style={{ width: `${percent}%` }} />
        </div>
      )}

      <p className={`update-message ${status.state === 'error' ? 'failed' : ''}`} role={status.state === 'error' ? 'alert' : undefined}>
        {status.state === 'unavailable' && 'Atualizações automáticas estão disponíveis no app instalado para Windows. Nesta execução de desenvolvimento, elas estão desativadas.'}
        {status.state === 'idle' && (status.checkedAt
          ? `Você está na versão mais recente. Última verificação às ${timeOf(status.checkedAt)}.`
          : 'Ainda não verificado nesta sessão. Verifique para consultar a versão publicada.')}
        {status.state === 'checking' && 'Consultando a versão publicada…'}
        {status.state === 'available' && `Claudio ${status.version} disponível. O download acontece em segundo plano e você pode continuar trabalhando.`}
        {status.state === 'downloading' && 'Baixando atualização… Você pode continuar trabalhando enquanto isso.'}
        {status.state === 'downloaded' && 'Atualização pronta. Termine suas execuções antes de reiniciar: as conversas e os ajustes continuam onde estão.'}
        {status.state === 'error' && status.message}
      </p>

      {status.state !== 'unavailable' && (
        <div className="update-actions">
          {status.state === 'available' && (
            <button className="button primary" onClick={() => void run(() => api.updates.download())}>
              <ArrowDownToLine size={14} aria-hidden />Baixar atualização
            </button>
          )}
          {status.state === 'downloaded' && (
            <button className="button primary" onClick={() => void run(() => api.updates.install())}>
              <RotateCcw size={14} aria-hidden />Reiniciar e atualizar
            </button>
          )}
          {canCheck && (
            <button className={`button ${incoming ? 'quiet' : ''}`} onClick={() => void run(() => api.updates.check())}>
              <RefreshCw size={13} aria-hidden />Verificar atualizações
            </button>
          )}
          {status.state === 'checking' && (
            <button className="button" disabled>
              <RefreshCw size={13} className="spin" aria-hidden />Verificando…
            </button>
          )}
        </div>
      )}
    </div>
  )
}
