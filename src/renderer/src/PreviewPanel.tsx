import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp, ExternalLink, MonitorPlay, PanelRight, Play, RotateCw, Square, Terminal as TerminalIcon, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { EMPTY_PREVIEW, PREVIEW_WIDTHS, type PreviewLog, type PreviewState } from '../../shared/app-preview'
import type { ProcessInfo } from '../../shared/processes'
import { readableOutput, remoteErrorMessage } from './format'
import { api } from './store'

const MAX_OUTPUT = 100_000
const MAX_LOGS = 300

const LEVEL_LABEL: Record<PreviewLog['level'], string> = { error: 'erro', warning: 'aviso', info: 'info' }
const KIND_LABEL: Record<PreviewLog['kind'], string> = { console: 'console', network: 'rede', load: 'carregamento' }

function statusOf(info: ProcessInfo): { label: string; tone: 'running' | 'ok' | 'failed' } {
  if (info.status === 'running') return { label: 'rodando', tone: 'running' }
  if (info.status === 'stopped') return { label: 'parado', tone: 'ok' }
  return info.exitCode === 0 ? { label: 'terminou', tone: 'ok' } : { label: `terminou com código ${info.exitCode ?? '?'}`, tone: 'failed' }
}

/** What a process printed, live. Only for the one whose output the person opened. */
function ProcessOutput({ id }: { id: string }) {
  const [output, setOutput] = useState('')
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    let alive = true
    let base: string | null = null
    let early = ''
    // Subscribed before reading, so nothing printed in between is lost.
    const unsubscribe = api.on((event) => {
      if (event.type !== 'process-output' || event.id !== id) return
      if (base === null) early += event.text
      else setOutput((current) => (current + event.text).slice(-MAX_OUTPUT))
    })
    void api.processes.read(id).then(({ output: text }) => {
      if (!alive) return
      // What arrived while reading may already be in the snapshot: keep the part that is not.
      base = text
      setOutput((text.endsWith(early) ? text : text + early).slice(-MAX_OUTPUT))
    }).catch(() => undefined)
    return () => { alive = false; unsubscribe() }
  }, [id])
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [output])
  return <pre className="preview-output" ref={box} aria-label="Saída do processo">{readableOutput(output) || 'Sem saída ainda.'}</pre>
}

interface Props {
  threadId: string
  workspace: string
  open: boolean
  projectOpen: boolean
  onToggleProject(): void
  onShowTerminal(): void
  onClose(): void
  /** The edge that changes the panel's width. */
  resizer?: ReactNode
}

/**
 * The project's app, running: its processes (a development server, say), the page they serve, and
 * what the page reports. The page itself is a native view the main process lays over the viewport.
 */
export function PreviewPanel({ threadId, workspace, open, projectOpen, onToggleProject, onShowTerminal, onClose, resizer }: Props) {
  const [processes, setProcesses] = useState<ProcessInfo[]>([])
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [loaded, setLoaded] = useState(false)
  const [command, setCommand] = useState('')
  const [outputOf, setOutputOf] = useState<string | null>(null)
  const [state, setState] = useState<PreviewState>(EMPTY_PREVIEW)
  const [address, setAddress] = useState('')
  const [editing, setEditing] = useState(false)
  const [logs, setLogs] = useState<PreviewLog[]>([])
  const [consoleOpen, setConsoleOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const consoleList = useRef<HTMLOListElement>(null)
  const workspaceRef = useRef(workspace)
  workspaceRef.current = workspace
  // What this project's preview had when the app was last closed, read with the rest of its state.
  const remembered = useRef<{ url: string | null; commands: string[] } | null>(null)
  // Like a browser's console: what the page on screen reported. The agent can still read earlier pages'.
  const pageLogs = state.openedAt === null ? logs : logs.filter((entry) => entry.at >= state.openedAt!)
  const errors = pageLogs.filter((entry) => entry.level === 'error').length

  useEffect(() => {
    let alive = true
    setLoaded(false)
    setProcesses([])
    setState(EMPTY_PREVIEW)
    setLogs([])
    setOutputOf(null)
    setError(null)
    const unsubscribe = api.on((event) => {
      if (event.type === 'process-changed' && event.process.workspace === workspaceRef.current) {
        const next = event.process
        setProcesses((all) => (all.some((entry) => entry.id === next.id) ? all.map((entry) => (entry.id === next.id ? next : entry)) : [...all, next]))
      }
      if (event.type === 'process-removed') setProcesses((all) => all.filter((entry) => entry.id !== event.id))
      if (event.type === 'preview-state' && event.workspace === workspaceRef.current) setState(event.state)
      if (event.type === 'preview-log' && event.workspace === workspaceRef.current) setLogs((all) => [...all, event.entry].slice(-MAX_LOGS))
    })
    void Promise.all([api.processes.list(threadId), api.preview.state(threadId), api.preview.logs(threadId), api.processes.suggestions(threadId), api.preview.remembered(threadId)])
      .then(([list, current, entries, offered, saved]) => {
        if (!alive) return
        remembered.current = saved
        setProcesses(list)
        setState(current)
        setLogs(entries.slice(-MAX_LOGS))
        setSuggestions(offered)
        setLoaded(true)
      })
      .catch((cause) => alive && setError(remoteErrorMessage(cause)))
    return () => {
      alive = false
      unsubscribe()
    }
  }, [threadId, workspace])

  useEffect(() => {
    if (!editing) setAddress(state.url ?? '')
  }, [state.url, editing])

  useEffect(() => {
    if (consoleOpen && consoleList.current) consoleList.current.scrollTop = consoleList.current.scrollHeight
  }, [pageLogs.length, consoleOpen])

  const navigate = async (target: string): Promise<void> => {
    setError(null)
    setOpening(true)
    try {
      const result = await api.preview.open(threadId, target)
      setState(result)
      if (result.failure) setError(`Não foi possível abrir ${target}: ${result.failure}`)
    } catch (cause) {
      setError(remoteErrorMessage(cause))
    } finally {
      setOpening(false)
    }
  }

  // A server that just said where it listens opens by itself, when nothing else is on screen.
  const autoOpened = useRef(new Set<string>())
  useEffect(() => {
    if (!open || !loaded || state.url || opening) return
    const ready = processes.find((entry) => entry.status === 'running' && entry.url && !autoOpened.current.has(entry.id))
    if (!ready?.url) return
    autoOpened.current.add(ready.id)
    // Its output did its job while it started: the room goes to the page.
    setOutputOf((current) => (current === ready.id ? null : current))
    void navigate(ready.url)
  }, [processes, open, loaded, state.url, opening]) // eslint-disable-line react-hooks/exhaustive-deps

  // After a restart the last page opens again, once per project and only while the panel is showing:
  // a hidden panel loads nothing. A server the app started is not running then, so its page waits for
  // the person to start it again, and the address it prints opens it (the effect above).
  const restoredPages = useRef(new Set<string>())
  useEffect(() => {
    if (!open || !loaded || state.url || opening || restoredPages.current.has(workspace)) return
    restoredPages.current.add(workspace)
    const saved = remembered.current
    if (saved?.url && saved.commands.length === 0 && !processes.some((entry) => entry.status === 'running')) void navigate(saved.url)
  }, [open, loaded, state.url, opening, workspace]) // eslint-disable-line react-hooks/exhaustive-deps

  // The page is a native layer: it follows the viewport, and hides under dialogs, which it would cover.
  const hasPage = state.url !== null
  useLayoutEffect(() => {
    const element = viewport.current
    if (!open || !hasPage || !element) {
      void api.preview.place(threadId, null)
      return
    }
    let frame = 0
    let sent = ''
    const update = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const rect = element.getBoundingClientRect()
        const covered = document.querySelector('[aria-modal="true"]') !== null
        const area = covered || rect.width < 1 || rect.height < 1 ? null : { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
        const key = JSON.stringify(area)
        if (key === sent) return
        sent = key
        void api.preview.place(threadId, area)
      })
    }
    update()
    const resize = new ResizeObserver(update)
    resize.observe(element)
    const mutations = new MutationObserver(update)
    mutations.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('resize', update)
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', update)
      void api.preview.place(threadId, null)
    }
  }, [open, hasPage, threadId])

  const act = async (action: () => Promise<unknown>): Promise<void> => {
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(remoteErrorMessage(cause))
    }
  }

  const start = async (line: string): Promise<void> => {
    const text = line.trim()
    if (!text) return
    await act(async () => {
      const started = await api.processes.start(threadId, text)
      setProcesses((all) => (all.some((entry) => entry.id === started.id) ? all : [...all, started]))
      setCommand('')
      setOutputOf(started.id)
    })
  }

  const submitAddress = (event: FormEvent): void => {
    event.preventDefault()
    setEditing(false)
    if (address.trim()) void navigate(address)
  }

  const running = processes.filter((entry) => entry.status === 'running')
  const offered = running.length === 0 ? suggestions.filter((line) => !processes.some((entry) => entry.command === line)).slice(0, 3) : []
  const zoom = state.zoom < 1 ? `${Math.round(state.zoom * 100)}%` : null

  return (
    <aside className="terminal-panel preview-panel" aria-label="Prévia do app" hidden={!open}>
      <div className="terminal-head">
        <MonitorPlay size={14} aria-hidden />
        <strong>Prévia</strong>
        {state.title && <span className="preview-title" title={state.title}>{state.title}</span>}
      </div>
      <div className="preview-toolbar">
        <span className="preview-section">Processos</span>
        <span className="preview-spacer" />
        <button className="icon-button" aria-label="Mostrar terminais" title="Terminal" onClick={onShowTerminal}><TerminalIcon size={15} /></button>
        <button className="icon-button" aria-label={projectOpen ? 'Ocultar Arquivos e Git' : 'Mostrar Arquivos e Git'} aria-pressed={projectOpen} title="Arquivos e Git" onClick={onToggleProject}><PanelRight size={15} /></button>
        <button className="icon-button" aria-label="Ocultar a prévia" title="Ocultar sem parar os processos" onClick={onClose}><X size={15} /></button>
      </div>

      {processes.length > 0 && (
        <ul className="preview-processes" aria-label="Processos do projeto">
          {processes.map((entry) => {
            const status = statusOf(entry)
            const showing = outputOf === entry.id
            return (
              <li key={entry.id} className={`preview-process ${status.tone}`}>
                <div className="preview-process-row">
                  <span className="preview-dot" aria-hidden />
                  <span className="preview-command" title={`${entry.command}\n${entry.origin === 'agent' ? 'Iniciado pelo agente' : 'Iniciado por você'}`}>{entry.command}</span>
                  <span className="visually-hidden">{status.label}</span>
                  {entry.url && entry.status === 'running' && (
                    <button className="preview-url" title={`Abrir ${entry.url} na prévia`} onClick={() => void navigate(entry.url!)}>{entry.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}</button>
                  )}
                  {entry.status !== 'running' && <span className="preview-ended">{status.label}</span>}
                  <button className="icon-button" aria-label={showing ? `Ocultar a saída de ${entry.command}` : `Ver a saída de ${entry.command}`} aria-pressed={showing} title="Saída" onClick={() => setOutputOf(showing ? null : entry.id)}>
                    {showing ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>
                  <button className="icon-button" aria-label={entry.status === 'running' ? `Reiniciar ${entry.command}` : `Iniciar de novo ${entry.command}`} title={entry.status === 'running' ? 'Reiniciar' : 'Iniciar de novo'}
                    onClick={() => void act(async () => {
                      const next = await api.processes.restart(entry.id)
                      if (showing) setOutputOf(next.id)
                    })}>
                    {entry.status === 'running' ? <RotateCw size={13} /> : <Play size={13} />}
                  </button>
                  {entry.status === 'running'
                    ? <button className="icon-button" aria-label={`Parar ${entry.command}`} title="Parar com tudo o que ele iniciou" onClick={() => void act(() => api.processes.stop(entry.id))}><Square size={12} /></button>
                    : <button className="icon-button" aria-label={`Tirar ${entry.command} da lista`} title="Tirar da lista" onClick={() => void act(() => api.processes.remove(entry.id))}><X size={13} /></button>}
                </div>
                {showing && <ProcessOutput id={entry.id} />}
              </li>
            )
          })}
        </ul>
      )}

      <form className="preview-start" onSubmit={(event) => { event.preventDefault(); void start(command) }}>
        <input aria-label="Comando para iniciar" placeholder="Comando, como npm run dev" value={command} spellCheck={false} onChange={(event) => setCommand(event.target.value)} />
        <button className="button" type="submit" disabled={!command.trim()}><Play size={12} aria-hidden /> Iniciar</button>
      </form>
      {offered.length > 0 && (
        <div className="preview-suggestions" aria-label="Comandos deste projeto">
          {offered.map((line) => <button key={line} className="preview-chip" title={`Iniciar ${line}`} onClick={() => void start(line)}>{line}</button>)}
        </div>
      )}

      <form className="preview-address" onSubmit={submitAddress}>
        <button type="button" className="icon-button" aria-label="Voltar" disabled={!state.canGoBack} onClick={() => void api.preview.back(threadId)}><ArrowLeft size={14} /></button>
        <button type="button" className="icon-button" aria-label="Avançar" disabled={!state.canGoForward} onClick={() => void api.preview.forward(threadId)}><ArrowRight size={14} /></button>
        <button type="button" className="icon-button" aria-label="Recarregar a página" disabled={!hasPage} onClick={() => void act(() => api.preview.reload(threadId))}><RotateCw size={14} className={state.loading || opening ? 'spin' : undefined} /></button>
        <input aria-label="Endereço da página" placeholder="localhost:5173" value={address} spellCheck={false}
          onFocus={() => setEditing(true)} onBlur={() => setEditing(false)} onChange={(event) => setAddress(event.target.value)} />
        <button type="button" className="icon-button" aria-label="Abrir no navegador" title="Abrir no navegador do sistema" disabled={!hasPage} onClick={() => void act(() => api.preview.openExternal(threadId))}><ExternalLink size={14} /></button>
      </form>
      <div className="preview-widths" role="group" aria-label="Largura da página">
        <button aria-pressed={state.width === null} onClick={() => void act(() => api.preview.setWidth(threadId, null))}>Ajustar</button>
        {PREVIEW_WIDTHS.map((entry) => (
          <button key={entry.width} aria-pressed={state.width === entry.width} aria-label={`${entry.label}, ${entry.width} px`} title={`${entry.label}: ${entry.width} px de largura`}
            onClick={() => void act(() => api.preview.setWidth(threadId, entry.width))}>{entry.width}</button>
        ))}
        {zoom && <span className="preview-zoom" title="A página é mais larga que o painel e aparece reduzida">{zoom}</span>}
      </div>

      {error && <div className="preview-error" role="alert">{error}</div>}
      <div className="preview-viewport" ref={viewport}>
        {!hasPage && (
          <p className="preview-empty">
            {running.length
              ? 'Clique no endereço do processo ou digite um endereço local acima.'
              : 'Inicie o servidor do projeto acima, ou digite o endereço de um que já esteja rodando.'}
          </p>
        )}
      </div>

      <div className={`preview-console${consoleOpen ? ' open' : ''}`}>
        <div className="preview-console-head">
          <button className="preview-console-toggle" aria-expanded={consoleOpen} onClick={() => setConsoleOpen(!consoleOpen)}>
            {consoleOpen ? <ChevronDown size={13} aria-hidden /> : <ChevronUp size={13} aria-hidden />}
            Console
            {errors > 0 && <span className="preview-badge" aria-label={`${errors} ${errors === 1 ? 'erro' : 'erros'}`}>{errors}</span>}
          </button>
          {consoleOpen && pageLogs.length > 0 && <button className="preview-clear" onClick={() => void act(async () => { await api.preview.clearLogs(threadId); setLogs([]) })}>Limpar</button>}
        </div>
        {consoleOpen && (
          pageLogs.length === 0
            ? <p className="preview-console-empty">Nada registrado. Erros do console, da rede e do carregamento aparecem aqui.</p>
            : (
              <ol className="preview-logs" ref={consoleList} aria-label="Registros da página">
                {pageLogs.map((entry, index) => (
                  <li key={`${entry.at}-${index}`} className={`preview-log ${entry.level}`}>
                    <span className="preview-log-tag">{LEVEL_LABEL[entry.level]} · {KIND_LABEL[entry.kind]}</span>
                    <span className="preview-log-text">{entry.text}</span>
                    {entry.source && entry.kind === 'console' && <span className="preview-log-source">{entry.source}</span>}
                  </li>
                ))}
              </ol>
            )
        )}
      </div>
      {resizer}
    </aside>
  )
}
