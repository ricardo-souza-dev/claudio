import { ArrowDownToLine, ExternalLink, Hand, Hourglass, RefreshCw, RotateCcw, ShieldCheck } from 'lucide-react'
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

/** `compact`: the banner in the sidebar, only when there is something to do. `embedded`: a section of Ajustes → Geral. */
export function Updates({ compact = false, embedded = false }: { compact?: boolean; embedded?: boolean }) {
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

  if (compact) {
    if (!status || !['available', 'downloading', 'downloaded'].includes(status.state)) return null
    return (
      <section className="update-banner" aria-label="Atualizações" aria-live="polite">
        {status.state === 'available' && <><span>Claudio {status.version} disponível. </span><button className="button" onClick={() => void run(() => api.updates.download())}>Baixar atualização</button></>}
        {status.state === 'downloading' && <span>Baixando atualização… {status.percent ?? 0}%</span>}
        {status.state === 'downloaded' && <><span>Atualização pronta. Termine suas execuções antes de reiniciar. </span><button className="button" onClick={() => void run(() => api.updates.install())}>Reiniciar e atualizar</button></>}
        {error && <p role="alert">{error}</p>}
      </section>
    )
  }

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
  const badge = BADGES[status.state]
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
        {status.state === 'idle' && 'Nenhuma atualização pendente. Verifique para consultar a versão publicada.'}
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
