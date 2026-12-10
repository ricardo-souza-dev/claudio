import { ArrowDownToLine, ExternalLink, Hand, Hourglass, LoaderCircle, RefreshCw, RotateCcw, ShieldCheck, type LucideIcon } from 'lucide-react'
import { useEffect, useState, type CSSProperties } from 'react'
import type { UpdateStatus } from '../../shared/types'
import { api } from './store'
import { remoteErrorMessage } from './format'
import { Mark } from './Mark'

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

/** "agora mesmo", "há 12 min", "há 3 h": how long ago, in the words of a status line. */
function sinceText(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  if (minutes < 1) return 'agora mesmo'
  if (minutes < 60) return `há ${minutes} min`
  return `há ${Math.floor(minutes / 60)} h`
}

/** The current time, refreshed every `ms`, so relative times stay true while the window is open. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(timer)
  }, [ms])
  return now
}

/** The pill at the right of the card: the state, and the next step when there is one. */
interface Pill {
  /** Green when current, orange while a new version waits, blue while checking, red on failure. */
  tone: Tone
  text: string
  /** What a click does. Without it, the pill only shows the state. */
  action?: { run: 'check' | 'download' | 'install'; label: string }
  /** Filled: the step the person is expected to take. */
  primary?: boolean
  icon?: LucideIcon
  spin?: boolean
  title: string
}

/** What the card offers in each state. "Em dia" only after the published version was really read. */
function pillOf(status: UpdateStatus, now: number, platform: string): Pill {
  switch (status.state) {
    case 'idle':
      return status.checkedAt
        ? {
            tone: 'ok', text: 'Em dia', action: { run: 'check', label: 'Em dia. Verificar atualizações de novo' },
            title: `Verificado ${sinceText(status.checkedAt, now)}, às ${timeOf(status.checkedAt)}. Clique para verificar de novo.`
          }
        : { tone: 'muted', text: 'Verificar', icon: RefreshCw, action: { run: 'check', label: 'Verificar atualizações' }, title: 'Procurar uma versão nova agora' }
    case 'checking':
      return { tone: 'busy', text: 'Verificando', icon: LoaderCircle, spin: true, title: 'Consultando a versão publicada' }
    case 'available':
      return { tone: 'new', text: 'Baixar', icon: ArrowDownToLine, primary: true, action: { run: 'download', label: 'Baixar atualização' }, title: `Baixar a versão ${status.version ?? 'nova'}. Você pode continuar trabalhando.` }
    case 'downloading':
      return { tone: 'new', text: `${status.percent ?? 0}%`, title: 'Baixando a atualização. Você pode continuar trabalhando.' }
    case 'downloaded':
      return { tone: 'new', text: 'Reiniciar', icon: RotateCcw, primary: true, action: { run: 'install', label: 'Reiniciar e atualizar' }, title: 'Termine as execuções antes: as conversas e os ajustes continuam onde estão.' }
    case 'error':
      return { tone: 'error', text: 'Tentar de novo', icon: RefreshCw, action: { run: 'check', label: 'Tentar de novo: verificar atualizações' }, title: status.message ?? 'A verificação falhou.' }
    case 'unavailable':
      // Only the installed app for Windows updates itself: there, this means a development run.
      return platform === 'win32'
        ? { tone: 'muted', text: 'Modo dev', title: 'Atualizações automáticas só no app instalado. Nesta execução de desenvolvimento, elas estão desativadas.' }
        : { tone: 'muted', text: 'Manual', title: 'Neste sistema, baixe as versões novas pelo site.' }
  }
}

const UPDATE_ACTIONS = { check: () => api.updates.check(), download: () => api.updates.download(), install: () => api.updates.install() }

/**
 * The installed version and its updates, as a one-line card at the foot of the sidebar: Claudio's
 * icon and version on the left, and on the right a pill with the state or the next step (check,
 * download, restart). The left part opens the full view in Ajustes → Geral, with what is new.
 */
export function VersionCard({ onOpen }: { onOpen(): void }) {
  const { status, error, run } = useUpdateStatus()
  const now = useNow(30_000)
  if (!status) return null
  const pill = pillOf(status, now, window.uni.platform)
  const Icon = pill.icon
  const incoming = (status.state === 'available' || status.state === 'downloading' || status.state === 'downloaded') && status.version
  const percent = status.percent ?? 0
  const content = (
    <>
      {status.state === 'downloading' ? (
        <span className="version-card-ring" role="progressbar" aria-label="Download da atualização" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
          style={{ '--percent': percent } as CSSProperties} />
      ) : Icon ? (
        <Icon size={12} strokeWidth={2.25} className={pill.spin ? 'spin' : undefined} aria-hidden />
      ) : (
        <span className="version-card-dot" aria-hidden />
      )}
      {/* "Em dia" turns into "verify again" under the pointer. */}
      {pill.tone === 'ok' && pill.action && <RefreshCw size={12} strokeWidth={2.25} className="version-card-again" aria-hidden />}
      <span>{pill.text}</span>
    </>
  )
  return (
    <section className="version-card" data-tone={pill.tone} data-state={status.state} aria-label="Versão e atualizações">
      <div className="version-card-row">
        <button className="version-card-main" onClick={onOpen} aria-live="polite"
          title={incoming ? `Versão ${status.version} disponível. Ver novidades em Ajustes → Geral` : 'Ver versão e atualizações em Ajustes → Geral'}>
          <span className="version-card-icon" aria-hidden>
            <Mark size={14} />
          </span>
          {/* With a new version, the path between the two takes the name's place: the icon already says Claudio. */}
          <span className="version-card-title">
            {incoming ? (
              <span className="version-card-version">
                {status.currentVersion} <span className="version-card-arrow">→</span> <span className="version-card-next">{status.version}</span>
              </span>
            ) : (
              <>
                <span className="version-card-name">Claudio</span>
                <span className="version-card-version">{status.currentVersion}</span>
              </>
            )}
          </span>
        </button>
        {pill.action ? (
          <button className={`version-card-pill${pill.primary ? ' primary' : ''}`} aria-label={pill.action.label} title={pill.title}
            onClick={() => void run(UPDATE_ACTIONS[pill.action!.run])}>
            {content}
          </button>
        ) : (
          <span className="version-card-pill" title={pill.title}>{content}</span>
        )}
      </div>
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
