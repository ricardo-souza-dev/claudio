import { Archive, ArchiveRestore, ChevronRight, Folder, FolderOpen, GitBranch, Monitor, MonitorPlay, Moon, PanelLeftOpen, PanelRight, Pencil, Plus, Settings as SettingsIcon, Sun, Terminal as TerminalIcon, Trash2, Wrench } from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { chooseAutoModel, estimateTurn, type TaskInfo } from '../../shared/auto-model'
import { isAppMessage, modelKey, NEW_THREAD_TITLE, summaryOf, type Compaction, type Effort, type Message, type ModelInfo, type ModelRef, type OutgoingAttachment, type PermissionMode, type ThreadSummary } from '../../shared/types'
import { chooseCut } from '../../shared/compaction'
import { longConversation } from '../../shared/long-conversation'
import type { SkillInfo } from '../../shared/skills'
import { translateForTerminal } from '../../shared/powershell'
import { promptCacheOf, summarizeUsage } from '../../shared/usage'
import { ChangesPanel } from './ChangesPanel'
import { ColumnResizer } from './ColumnResizer'
import { applyWidths, isDragging, RAIL_WIDTH, validWidths, type ColumnWidths } from './columns'
import { Composer, type ComposerHandle } from './Composer'
import { ContextMeter } from './ContextMeter'
import { folderName, modelLabel, remoteErrorMessage } from './format'
import { LivePanel, type QueuedMessage } from './LivePanel'
import { LongConversationNotice } from './LongConversationNotice'
import { ModelPicker } from './ModelPicker'
import { ProjectPanel } from './ProjectPanel'
import { Settings, type SettingsTab } from './Settings'
import { api, useAppStore } from './store'
import { Transcript } from './Transcript'
import { VersionCard } from './Updates'
import { Mark } from './Mark'
import { TerminalPanel } from './TerminalPanel'
import { PreviewPanel } from './PreviewPanel'
import { Welcome, WelcomeLayout } from './Welcome'

/** Below this width the panel stays closed until asked for, leaving the conversation room to breathe. */
const PANEL_MIN_WIDTH = 1100
/** Before the first answer there is no count yet: this covers the instructions and tools. */
const BASELINE_CONTEXT_TOKENS = 2000
const RECENT_MESSAGES = 6

/** What the conversation so far says about the next message. A compaction makes the context smaller. */
function taskFrom(messages: Message[], models: ModelInfo[], text: string, hasImages: boolean, compactions: Compaction[] = []): TaskInfo {
  const recentToolCalls = messages.slice(-RECENT_MESSAGES).reduce((sum, message) => sum + message.parts.filter((part) => part.type === 'tool_call').length, 0)
  const contextTokens = summarizeUsage(messages, models, compactions).context || BASELINE_CONTEXT_TOKENS
  return { text, hasImages, recentToolCalls, contextTokens, cache: promptCacheOf(messages, compactions) }
}

interface ProjectGroup {
  workspace: string | null
  threads: ThreadSummary[]
}

/** Conversations by project, most recently used first. Summaries already arrive in that order. */
function groupByProject(summaries: ThreadSummary[]): ProjectGroup[] {
  const groups = new Map<string | null, ProjectGroup>()
  for (const summary of summaries) {
    // A conversation still waiting for its project has nothing to show yet. Archived ones have their own section.
    if ((summary.workspace === null && summary.title === NEW_THREAD_TITLE) || summary.archived) continue
    const group = groups.get(summary.workspace) ?? { workspace: summary.workspace, threads: [] }
    group.threads.push(summary)
    groups.set(summary.workspace, group)
  }
  return [...groups.values()]
}

function ProjectChooser({ recent, error, onChoose }: { recent: string[]; error: string | null; onChoose(folder?: string): void }) {
  const [cloning, setCloning] = useState<'closed' | 'open' | 'busy'>('closed')
  const [address, setAddress] = useState('')
  const [cloneError, setCloneError] = useState<string | null>(null)
  const clone = async (): Promise<void> => {
    if (!address.trim() || cloning === 'busy') return
    setCloneError(null)
    setCloning('busy')
    try {
      const folder = await api.system.cloneRepository(address.trim())
      setCloning('open')
      if (folder) onChoose(folder)
    } catch (cause) {
      setCloneError(remoteErrorMessage(cause))
      setCloning('open')
    }
  }
  return (
    <WelcomeLayout className="chooser">
      <h1>Em qual projeto vamos trabalhar?</h1>
      <p>Toda conversa parte de uma pasta no seu computador. Assim, qualquer modelo trabalha com o contexto geral do projeto.</p>
      <div className="chooser-actions">
        <button className="button primary" onClick={() => onChoose()}>
          <FolderOpen size={14} aria-hidden /> Escolher a pasta do projeto
        </button>
        {cloning === 'closed' && (
          <button className="button" onClick={() => setCloning('open')}>
            <GitBranch size={14} aria-hidden /> Clonar um repositório
          </button>
        )}
      </div>
      {cloning !== 'closed' && (
        <form className="clone-form" onSubmit={(event) => { event.preventDefault(); void clone() }}>
          <input
            className="panel-input"
            aria-label="Endereço do repositório"
            placeholder="https://github.com/dono/projeto.git"
            value={address}
            disabled={cloning === 'busy'}
            autoFocus
            spellCheck={false}
            onChange={(event) => setAddress(event.target.value)}
          />
          <button className="button primary" type="submit" disabled={!address.trim() || cloning === 'busy'}>
            {cloning === 'busy' ? 'Clonando…' : 'Clonar'}
          </button>
          <span className="clone-hint">Depois você escolhe em qual pasta ele fica.</span>
          {cloneError && <p className="result failed" role="alert">{cloneError}</p>}
        </form>
      )}
      {error && (
        <p className="result failed" role="alert">
          {error}
        </p>
      )}
      {recent.length > 0 && (
        <div className="recent-projects">
          <h2>Recentes</h2>
          {recent.map((folder) => (
            <button key={folder} className="recent-project" onClick={() => onChoose(folder)} title={folder}>
              <Folder size={13} aria-hidden />
              <span className="recent-name">{folderName(folder)}</span>
              <span className="recent-path">{folder}</span>
            </button>
          ))}
        </div>
      )}
    </WelcomeLayout>
  )
}

/** What a conversation is doing, for the ones that are not in front: waiting for you, working, or just ended. */
function ThreadStatus({ waiting, running, unseen }: { waiting: boolean; running: boolean; unseen: 'done' | 'error' | undefined }) {
  if (waiting) return <span className="thread-status waiting" role="img" aria-label="Esperando você" title="Esperando você" />
  if (running) return <span className="node pulse small" role="img" aria-label="Trabalhando" title="Trabalhando" />
  if (unseen) return <span className={`thread-status ${unseen}`} role="img" aria-label={unseen === 'error' ? 'Parou com erro' : 'Terminou'} title={unseen === 'error' ? 'Parou com erro' : 'Terminou'} />
  return null
}

export function App() {
  const store = useAppStore()
  const { state } = store
  const { thread, listing, prefs } = state
  useEffect(() => {
    document.documentElement.dataset.theme = prefs.theme
  }, [prefs.theme])
  // The column on the right holds the terminals or the app preview, one at a time.
  const [dock, setDock] = useState<'terminal' | 'preview' | null>(null)
  const terminalOpen = dock === 'terminal'
  const previewOpen = dock === 'preview'
  const setTerminalOpen = (open: boolean): void => setDock((current) => (open ? 'terminal' : current === 'terminal' ? null : current))
  const setPreviewOpen = (open: boolean): void => setDock((current) => (open ? 'preview' : current === 'preview' ? null : current))
  const activeThreadId = useRef(thread?.id)
  activeThreadId.current = thread?.id
  const activeWorkspace = useRef(thread?.workspace)
  activeWorkspace.current = thread?.workspace
  // The agent opened the preview of the project on screen: show it.
  useEffect(() => api.on((event) => {
    if (event.type === 'preview-show' && event.workspace === activeWorkspace.current) setDock('preview')
  }), [])
  // The preview panel comes back as it was left. Asked once, for the project the app opens on; until
  // the answer arrives, nothing is written, so the closed panel of a fresh start never overwrites it.
  const dockRestored = useRef(false)
  const dockReady = useRef(false)
  const firstProjectThread = thread?.workspace ? thread.id : null
  useEffect(() => {
    if (dockRestored.current || !firstProjectThread) return
    dockRestored.current = true
    api.preview.remembered(firstProjectThread)
      .then((saved) => {
        dockReady.current = true
        if (saved.open) setDock((current) => current ?? 'preview')
      })
      .catch(() => { dockReady.current = true })
  }, [firstProjectThread])
  useEffect(() => {
    const id = activeThreadId.current
    if (dockReady.current && id && activeWorkspace.current) void api.preview.setOpen(id, previewOpen).catch(() => undefined)
  }, [previewOpen])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Set only by what opens a particular tab; the rest open on the default one.
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>()
  const [toolCount, setToolCount] = useState(0)
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState<{ id: string; value: string } | null>(null)
  const titleSaving = useRef(false)
  const saveTitle = async (id: string, value: string) => {
    if (titleSaving.current) return
    titleSaving.current = true
    setEditingTitle(null)
    try {
      if (value.trim()) await api.threads.rename(id, value)
    } finally {
      titleSaving.current = false
    }
  }
  const [projectError, setProjectError] = useState<string | null>(null)
  const [compactError, setCompactError] = useState<string | null>(null)
  // The size at which the long-conversation notice was dismissed, per conversation, for this session.
  const [longDismissed, setLongDismissed] = useState<Record<string, number>>({})
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string | null>>(() => new Set())
  const projectGroupsId = useId()
  // Archived conversations stay folded away until asked for, or until one of them is opened.
  const [archivedOpen, setArchivedOpen] = useState(false)
  const archivedId = useId()
  useEffect(() => {
    if (thread?.archivedAt) setArchivedOpen(true)
  }, [thread?.id, thread?.archivedAt])
  // Switching to or creating a conversation reveals it, without preventing manual collapse.
  useEffect(() => {
    const workspace = thread?.workspace
    if (workspace === undefined) return
    setCollapsedProjects((current) => {
      if (!current.has(workspace)) return current
      const next = new Set(current)
      next.delete(workspace)
      return next
    })
  }, [thread?.id, thread?.workspace])
  const [queues, setQueues] = useState<Record<string, QueuedMessage[]>>({})
  const [pickerDraft, setPickerDraft] = useState({ text: '', hasImages: false })
  const [wide, setWide] = useState(() => window.innerWidth >= PANEL_MIN_WIDTH)
  const [panelWhenWide, setPanelWhenWide] = useState(true)
  const [panelWhenNarrow, setPanelWhenNarrow] = useState(false)
  const panelOpen = wide ? panelWhenWide : panelWhenNarrow
  const setPanelOpen = wide ? setPanelWhenWide : setPanelWhenNarrow
  const composer = useRef<ComposerHandle>(null)
  const sendRef = useRef<(text: string, attachments: OutgoingAttachment[]) => void>(() => undefined)
  const sendNowRequested = useRef(false)

  const running = thread ? state.running[thread.id] === true : false
  const hasProviders = listing.models.length > 0
  // A thread remembers its model; otherwise the last one used, otherwise the first available.
  const firstModel = listing.models[0]
  const model: ModelRef | null =
    thread?.model ?? prefs.lastModel ?? (firstModel ? { provider: firstModel.provider, id: firstModel.id } : null)

  const groups = useMemo(() => groupByProject(state.summaries), [state.summaries])
  const archived = useMemo(() => state.summaries.filter((summary) => summary.archived), [state.summaries])
  // Once the section empties it closes, so it comes back folded.
  useEffect(() => {
    if (archived.length === 0) setArchivedOpen(false)
  }, [archived.length])
  const recentProjects = useMemo(() => groups.flatMap((group) => (group.workspace ? [group.workspace] : [])), [groups])

  // With little room the panel would cover the message box, so there it only opens on request.
  // That choice lasts while the window stays narrow and leaves the one for a wide window alone.
  useEffect(() => {
    const onResize = (): void => {
      const nowWide = window.innerWidth >= PANEL_MIN_WIDTH
      setWide(nowWide)
      if (nowWide) setPanelWhenNarrow(false)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Widths the person dragged the side columns to. Compared as text, because every saved preference
  // arrives as a new object and re-applying in the middle of a drag would make the edge jump back.
  const appRef = useRef<HTMLDivElement>(null)
  const widthsText = JSON.stringify(prefs.columnWidths ?? null)
  const columnWidths = useMemo(() => validWidths(JSON.parse(widthsText)), [widthsText])
  const saveColumnWidths = (next: ColumnWidths): void => void store.setPrefs({ columnWidths: next })
  // Dragged far enough, the sidebar compacts to a strip of buttons, which keeps its saved width for when it opens.
  const compactSidebar = prefs.sidebarCompact === true
  const setCompactSidebar = (sidebarCompact: boolean): void => void store.setPrefs({ sidebarCompact })
  const hasProject = (thread?.workspace ?? null) !== null
  const columnsLayout = `${thread ? 'app' : 'splash'} ${panelOpen && hasProject} ${hasProject ? dock : null}`
  // Before paint, so a column that has to give way for the conversation never shows at the saved width first.
  useLayoutEffect(() => {
    const app = appRef.current
    if (!app) return
    const shown = compactSidebar ? { ...columnWidths, sidebar: RAIL_WIDTH } : columnWidths
    // While an edge is dragged, the drag owns the layout; it applies the saved widths when it ends.
    const fit = (): void => {
      if (!isDragging()) applyWidths(app, shown)
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [columnWidths, compactSidebar, columnsLayout, state.ready])

  // For the / menu. Read again when Ajustes closes, where skills are turned on and off.
  useEffect(() => {
    if (!thread || settingsOpen) return
    let current = true
    api.skills.list(thread.id).then((found) => current && setSkills(found), () => current && setSkills([]))
    return () => {
      current = false
    }
  }, [thread?.id, thread?.workspace, settingsOpen]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!thread) return
    void api.system.toolCount(thread.workspace).then(setToolCount)
  }, [thread?.id, thread?.workspace, state.mcp]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    composer.current?.focus()
    setProjectError(null)
  }, [thread?.id, thread?.workspace])

  // "Implementar no projeto" in a prototype window: the text waits in that conversation's box.
  const [prefillRequest, setPrefillRequest] = useState<{ threadId: string; text: string } | null>(null)
  useEffect(() => api.on((event) => {
    if (event.type === 'prefill') setPrefillRequest({ threadId: event.threadId, text: event.text })
  }), [])
  useEffect(() => {
    if (!prefillRequest || thread?.id !== prefillRequest.threadId) return
    composer.current?.prefill(prefillRequest.text)
    setPrefillRequest(null)
  }, [prefillRequest, thread?.id])

  // The next queued message goes out when a run ends on its own. After an error or an
  // interruption the person may want something else, so it waits for "Enviar agora".
  useEffect(() => {
    if (!thread || running) return
    const pending = queues[thread.id]
    if (!pending?.length) return
    const forced = sendNowRequested.current
    const interrupted = thread.lastRun === 'aborted' || thread.messages.findLast((message) => message.role === 'assistant')?.stop === 'aborted'
    if (!forced && (interrupted || thread.lastRun === 'error' || state.errors[thread.id])) return
    sendNowRequested.current = false
    setQueues((all) => ({ ...all, [thread.id]: pending.slice(1) }))
    sendRef.current(pending[0].text, pending[0].attachments)
  }, [running, thread?.id, queues]) // eslint-disable-line react-hooks/exhaustive-deps

  const openPicker = useCallback(() => {
    setPickerDraft(composer.current?.draft() ?? { text: '', hasImages: false })
    setPickerOpen(true)
    // Also brings in how fast each model has been since the list was last read.
    void store.refreshModels()
  }, [store])

  const startNew = useCallback(() => {
    // An untouched conversation is already a new one.
    if (thread && thread.messages.length === 0 && !state.running[thread.id]) {
      composer.current?.focus()
      return
    }
    // Most new conversations continue in the same project.
    void store.newThread(model, thread?.workspace ?? null)
  }, [thread, model, store, state.running])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (settingsOpen || !(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      if (key === 'k') {
        event.preventDefault()
        openPicker()
      } else if (key === 'n') {
        event.preventDefault()
        startNew()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [startNew, settingsOpen, openPicker])

  if (!state.ready || !thread) return <div className="splash" />

  const chooseModel = (next: ModelRef): void => {
    void api.threads.setModel(thread.id, next)
    store.patchThread({ ...thread, model: next })
    void store.setPrefs({ lastModel: next, autoModel: false })
  }

  // Stepping down mid-conversation loses the prompt cache. A conversation with no answers yet has none.
  const inConversation = thread.messages.some((message) => message.role === 'assistant') ? thread.model : null

  const modelInfo = listing.models.find((entry) => model && modelKey(entry) === modelKey(model))
  const compactBlocked = running ? 'Aguarde a execução terminar.' : !model ? 'Escolha um modelo para escrever o resumo.' : 'reason' in chooseCut(thread) ? (chooseCut(thread) as { reason: string }).reason : null
  const compactNow = (): void => {
    if (!model) return
    setCompactError(null)
    void api.chat.compact(thread.id, model).catch((error) => setCompactError(remoteErrorMessage(error)))
  }
  // Only between answers: during a run the person can't act on it yet.
  const asking = (state.questions[thread.id]?.length ?? 0) + (state.approvals[thread.id]?.length ?? 0) > 0
  const longInfo = running || asking ? null : longConversation(thread.messages, modelInfo, summarizeUsage(thread.messages, listing.models, thread.compactions).context, longDismissed[thread.id] ?? null)

  const send = (text: string, attachments: OutgoingAttachment[] = []): void => {
    let target = model
    let note: string | undefined
    if (prefs.autoModel && (text.trim() || attachments.length > 0)) {
      const hasImages = attachments.some((file) => file.mediaType.startsWith('image/'))
      const choice = chooseAutoModel(listing.models, taskFrom(thread.messages, listing.models, text, hasImages, thread.compactions), inConversation, { profile: prefs.performanceProfile ?? (prefs.economyMode ? 'economy' : 'balanced') })
      if (choice) {
        target = choice.model
        note = choice.note
      } else if (target) {
        note = 'Automático: faltam dados de preço dos modelos conectados, então mantive o modelo atual.'
      }
    }
    if (!target) return
    const hasImages = attachments.some((file) => file.mediaType.startsWith('image/'))
    const task = taskFrom(thread.messages, listing.models, text, hasImages, thread.compactions)
    const targetInfo = listing.models.find((entry) => modelKey(entry) === modelKey(target))
    const estimate = targetInfo ? estimateTurn(targetInfo, task).cost : null
    if (estimate !== null && prefs.warnCostUsd > 0 && estimate >= prefs.warnCostUsd) {
      const label = modelLabel(target, listing.models)
      const ok = window.confirm(`A primeira chamada está estimada em US$ ${estimate.toFixed(2)} com ${label}. Outras chamadas e ferramentas podem aumentar o custo.\n\nEnviar mesmo assim?`)
      if (!ok) return
    }
    const effort: Effort | null = prefs.effort
    store.send({ threadId: thread.id, text, model: target, permissionMode: prefs.permissionMode, effort, compactResponse: prefs.autoModel && (prefs.performanceProfile ?? (prefs.economyMode ? 'economy' : 'balanced')) === 'economy', note, attachments })
  }
  sendRef.current = send

  const queue = queues[thread.id] ?? []
  const updateQueue = (next: QueuedMessage[]): void => setQueues((all) => ({ ...all, [thread.id]: next }))
  const sendQueuedNow = (index: number): void => {
    sendNowRequested.current = true
    updateQueue([queue[index], ...queue.filter((_, position) => position !== index)])
    if (running) void api.chat.stop(thread.id)
  }
  // Answering a closing yes-or-no question in one click, wherever the message box could send. A queued message already answers it.
  const quickReply = thread.workspace !== null && model && queue.length === 0 ? send : undefined

  const chooseProject = async (folder?: string): Promise<void> => {
    setProjectError(null)
    const picked = folder ?? (await api.system.pickFolder())
    if (!picked) return
    try {
      store.patchThread(await api.threads.setWorkspace(thread.id, picked))
    } catch (error) {
      setProjectError(remoteErrorMessage(error))
    }
  }

  const openAnotherProject = (): void => {
    // An untouched conversation goes back to the chooser instead of leaving an empty one behind.
    if (thread.messages.length === 0 && !running) {
      if (thread.workspace) void api.threads.setWorkspace(thread.id, null).then(store.patchThread)
      return
    }
    void store.newThread(model, null)
  }

  // Under "Automático", this asks for the model it would pick for an ordinary piece of work.
  const commitRef = prefs.autoModel ? (chooseAutoModel(listing.models, { text: 'revise estas alterações' }, null, { profile: prefs.performanceProfile ?? (prefs.economyMode ? 'economy' : 'balanced') })?.model ?? model) : model
  const commitModel = commitRef ? { ref: commitRef, label: modelLabel(commitRef, listing.models) } : null

  const folderLocked = thread.system !== null
  const needsProject = thread.workspace === null && thread.messages.length === 0 && !running
  // Only conversations from before projects were required can be in this state.
  const withoutProject = thread.workspace === null && !needsProject
  const empty = thread.messages.length === 0 && !running
  const showTerminals = terminalOpen && thread.workspace !== null
  const showPreview = previewOpen && thread.workspace !== null
  const showPanel = panelOpen && thread.workspace !== null
  // The person's messages, oldest first: what the agent changed until the next one is that task.
  const tasks = thread.messages.flatMap((message) =>
    message.role === 'user' && !isAppMessage(message)
      ? [{ at: message.createdAt, text: message.parts.map((part) => (part.type === 'text' && !part.appContext ? part.text : '')).join('') }]
      : []
  )
  // Compacted, the sidebar has no room for each conversation's mark, so the button that opens it says when one needs a look.
  const othersNeedYou = compactSidebar && state.summaries.some((summary) =>
    summary.id !== thread.id && ((state.approvals[summary.id]?.length ?? 0) + (state.questions[summary.id]?.length ?? 0) > 0 || state.unseen[summary.id] !== undefined))

  const setArchived = (summary: ThreadSummary, value: boolean): void => {
    setConfirmingDelete(null)
    store.archiveThread(summary.id, value, thread.id, model, thread.workspace).catch((error: unknown) => window.alert(remoteErrorMessage(error)))
  }
  const openTitle = (summary: ThreadSummary): string => (summary.archived && summary.workspace ? `${summary.title} · ${folderName(summary.workspace)}` : summary.title)
  const threadOpen = (summary: ThreadSummary) => (
    <button className="thread-open" title={openTitle(summary)} onClick={() => void store.openThread(summary.id)} onDoubleClick={summary.archived ? undefined : () => setEditingTitle({ id: summary.id, value: summary.title })} aria-current={summary.id === thread.id}>
      <ThreadStatus waiting={(state.approvals[summary.id]?.length ?? 0) + (state.questions[summary.id]?.length ?? 0) > 0} running={Boolean(state.running[summary.id])} unseen={state.unseen[summary.id]} />
      <span className="thread-title">{summary.title}</span>
    </button>
  )
  // Two clicks, and moving away cancels. What the conversation cost stays in Gastos.
  const deleteButton = (summary: ThreadSummary) =>
    confirmingDelete === summary.id ? (
      <button
        className="thread-delete confirming"
        aria-label={`Confirmar: apagar “${summary.title}” para sempre`}
        title="Apaga a conversa e o registro de atividade. O que ela custou continua em Ajustes → Custos."
        onBlur={(event) => {
          if (!event.currentTarget.parentElement?.contains(event.relatedTarget as Node | null)) setConfirmingDelete(null)
        }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          setConfirmingDelete(null)
          void store.removeThread(summary.id, thread.id, model, thread.workspace)
        }}
      >
        Apagar?
      </button>
    ) : (
      <button className="thread-delete" aria-label={`Apagar “${summary.title}”`} title="Apagar" onClick={() => setConfirmingDelete(summary.id)}>
        <Trash2 size={13} />
      </button>
    )

  return (
    <div ref={appRef} className={`app${showPanel ? ' with-panel' : ''}${showTerminals || showPreview ? ' with-terminal' : ''}${compactSidebar ? ' sidebar-compact' : ''}`}>
      <aside className={`sidebar${compactSidebar ? ' compact' : ''}`} aria-label="Navegação principal">
        {/* The full sidebar stays mounted underneath, hidden, so a title being renamed or a folded project survive. */}
        {compactSidebar && (
          <div className="sidebar-rail">
            <div className="rail-brand"><Mark /></div>
            <button className="rail-button" aria-label={othersNeedYou ? 'Expandir barra lateral: há conversas com novidades' : 'Expandir barra lateral'} title="Expandir barra lateral" onClick={() => setCompactSidebar(false)}>
              <PanelLeftOpen size={16} aria-hidden />
              {othersNeedYou && <span className="rail-badge" aria-hidden />}
            </button>
            <button className="rail-button" aria-label="Nova conversa" title="Nova conversa (Ctrl+N)" onClick={startNew}>
              <Plus size={16} aria-hidden />
            </button>
            <button className="rail-button" aria-label="Abrir outro projeto" title="Abrir outro projeto" onClick={openAnotherProject}>
              <FolderOpen size={16} aria-hidden />
            </button>
            <div className="rail-spacer" />
            <button className="rail-button" aria-label="Ajustes" title="Ajustes" onClick={() => setSettingsOpen(true)}>
              <SettingsIcon size={16} aria-hidden />
            </button>
          </div>
        )}
        <div className="brand">
          <Mark />
          <span>claudio</span>
        </div>
        <div className="sidebar-actions">
          <button className="new-thread" onClick={startNew} title="Nova conversa (Ctrl+N)">
            <Plus size={15} aria-hidden />
            <span>Nova conversa</span>
            <kbd aria-hidden>Ctrl N</kbd>
          </button>
          <button className="open-project" onClick={openAnotherProject}>
            <FolderOpen size={15} aria-hidden /> Abrir outro projeto
          </button>
        </div>
        <nav className="thread-list" aria-label="Conversas por projeto">
          {groups.length > 0 && <div className="sidebar-section-label">Projetos</div>}
          {groups.map((group, index) => {
            const name = group.workspace ? folderName(group.workspace) : 'Sem projeto'
            const open = !collapsedProjects.has(group.workspace)
            const groupId = `${projectGroupsId}-${index}`
            return (
              <div className="sidebar-project" key={group.workspace ?? 'sem-projeto'}>
                <div className="thread-group" title={group.workspace ?? undefined}>
                  <button className="thread-group-toggle" aria-label={`Conversas de ${name}`} aria-expanded={open} aria-controls={groupId} onClick={() => setCollapsedProjects((current) => {
                    const next = new Set(current)
                    if (next.has(group.workspace)) next.delete(group.workspace)
                    else next.add(group.workspace)
                    return next
                  })}>
                    <ChevronRight size={12} className={`chevron${open ? ' rotated' : ''}`} aria-hidden />
                    <Folder size={13} aria-hidden />
                    <span className="thread-group-name">{name}</span>
                    <span className="thread-group-count" aria-label={`${group.threads.length} ${group.threads.length === 1 ? 'conversa' : 'conversas'}`}>{group.threads.length}</span>
                  </button>
                  {group.workspace && (
                    <button className="thread-group-add" aria-label={`Nova conversa em ${name}`} title={`Nova conversa em ${name}`} onClick={() => void store.newThread(model, group.workspace)}>
                      <Plus size={13} />
                    </button>
                  )}
                </div>
                <div id={groupId} hidden={!open}>
                {group.threads.map((summary) => (
                  <div key={summary.id} className={`thread-item${summary.id === thread.id ? ' active' : ''}`} onMouseLeave={() => setConfirmingDelete(null)}>
                    {threadOpen(summary)}
                    {editingTitle?.id === summary.id ? (
                      <input className="thread-rename-input" aria-label="Título da conversa" maxLength={120} autoFocus
                        value={editingTitle.value}
                        onFocus={(event) => event.currentTarget.select()}
                        onChange={(event) => setEditingTitle({ id: summary.id, value: event.target.value })}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void saveTitle(summary.id, editingTitle.value)
                          if (event.key === 'Escape') setEditingTitle(null)
                        }}
                        onBlur={() => void saveTitle(summary.id, editingTitle.value)} />
                    ) : (
                      <button className="thread-rename" aria-label={`Renomear “${summary.title}”`} title="Renomear" onClick={() => { setConfirmingDelete(null); setEditingTitle({ id: summary.id, value: summary.title }) }}>
                        <Pencil size={13} aria-hidden />
                      </button>
                    )}
                    <button className="thread-archive" aria-label={`Arquivar “${summary.title}”`}
                      title={state.running[summary.id] ? 'Pare a execução antes de arquivar' : 'Arquivar: sai da lista, e nada é apagado'}
                      disabled={Boolean(state.running[summary.id])} onClick={() => setArchived(summary, true)}>
                      <Archive size={13} aria-hidden />
                    </button>
                    {deleteButton(summary)}
                  </div>
                ))}
                </div>
              </div>
            )
          })}
          {archived.length > 0 && (
            <div className="sidebar-project sidebar-archived">
              <div className="thread-group">
                <button className="thread-group-toggle" aria-label="Conversas arquivadas" aria-expanded={archivedOpen} aria-controls={archivedId} onClick={() => setArchivedOpen(!archivedOpen)}>
                  <ChevronRight size={12} className={`chevron${archivedOpen ? ' rotated' : ''}`} aria-hidden />
                  <Archive size={13} aria-hidden />
                  <span className="thread-group-name">Arquivadas</span>
                  <span className="thread-group-count" aria-label={`${archived.length} ${archived.length === 1 ? 'conversa' : 'conversas'}`}>{archived.length}</span>
                </button>
              </div>
              <div id={archivedId} hidden={!archivedOpen}>
                {archived.map((summary) => (
                  <div key={summary.id} className={`thread-item${summary.id === thread.id ? ' active' : ''}`} onMouseLeave={() => setConfirmingDelete(null)}>
                    {threadOpen(summary)}
                    <button className="thread-archive" aria-label={`Desarquivar “${summary.title}”`} title="Desarquivar: volta para o projeto" onClick={() => setArchived(summary, false)}>
                      <ArchiveRestore size={13} aria-hidden />
                    </button>
                    {deleteButton(summary)}
                  </div>
                ))}
              </div>
            </div>
          )}
        </nav>
        <div className="sidebar-footer">
          <div className="sidebar-footer-controls">
            <button className="sidebar-settings" onClick={() => setSettingsOpen(true)}>
              <SettingsIcon size={15} aria-hidden /> Ajustes
            </button>
            <div className="theme-picker" role="group" aria-label="Tema da aparência">
              {([
                { value: 'light', label: 'Tema claro', Icon: Sun },
                { value: 'dark', label: 'Tema escuro', Icon: Moon },
                { value: 'system', label: 'Seguir tema do sistema', Icon: Monitor }
              ] as const).map(({ value, label, Icon }) => (
                <button key={value} aria-label={label} title={label} aria-pressed={prefs.theme === value} onClick={() => void store.setPrefs({ theme: value })}>
                  <Icon size={14} aria-hidden />
                </button>
              ))}
            </div>
          </div>
          <VersionCard onOpen={() => {
            setSettingsTab('general')
            setSettingsOpen(true)
          }} />
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="topbar-title">{needsProject ? 'Escolha um projeto' : thread.title}</div>
          {!needsProject && (
            <div className="topbar-chips">
              {thread.archivedAt && (
                <button className="context-chip action" aria-label="Conversa arquivada: desarquivar" title="Conversa arquivada. Clique para desarquivar; enviar uma mensagem também a tira do arquivo." onClick={() => setArchived(summaryOf(thread), false)}>
                  <ArchiveRestore size={12} aria-hidden /> Desarquivar
                </button>
              )}
              {thread.contextFiles.length > 0 && (
                <span className="context-chip" title={`Instruções do projeto: ${thread.contextFiles.join(', ')}`}>
                  {thread.contextFiles.join(' · ')}
                </span>
              )}
              <span className="context-chip" title="Ferramentas disponíveis para qualquer modelo nesta conversa">
                <Wrench size={12} aria-hidden /> {toolCount}
              </span>
              <button
                className="context-chip action"
                disabled={folderLocked}
                onClick={() => void chooseProject()}
                title={folderLocked ? `${thread.workspace ?? 'Sem projeto'}. O projeto é definido antes da primeira mensagem.` : (thread.workspace ?? undefined)}
              >
                <Folder size={12} aria-hidden /> {thread.workspace ? folderName(thread.workspace) : 'Sem projeto'}
              </button>
              {thread.workspace && <button className={`panel-toggle${showPreview ? ' on' : ''}`} aria-label={showPreview ? 'Ocultar a prévia do app' : 'Abrir a prévia do app'} aria-pressed={showPreview} title="Prévia do app" onClick={() => setPreviewOpen(!previewOpen)}><MonitorPlay size={15} /></button>}
              {thread.workspace && <button className={`panel-toggle${showTerminals ? ' on' : ''}`} aria-label={showTerminals ? 'Ocultar painel de terminais' : 'Abrir painel de terminais'} aria-pressed={showTerminals} title="Terminal" onClick={() => setTerminalOpen(!terminalOpen)}><TerminalIcon size={15} /></button>}
              {thread.workspace && (
                <button className={`panel-toggle${showPanel ? ' on' : ''}`} aria-label={showPanel ? 'Fechar painel do projeto' : 'Abrir painel do projeto'} aria-pressed={showPanel} title="Painel do projeto" onClick={() => setPanelOpen(!showPanel)}>
                  <PanelRight size={14} />
                </button>
              )}
            </div>
          )}
        </header>
        {needsProject ? (
          <ProjectChooser recent={recentProjects} error={projectError} onChoose={(folder) => void chooseProject(folder)} />
        ) : empty ? (
          <Welcome
            threadId={thread.id}
            workspace={thread.workspace ?? ''}
            toolCount={toolCount}
            canStart={hasProviders}
            onStarter={(text) => composer.current?.prefill(text)}
          >
            {projectError && (
              <p className="result failed" role="alert">
                {projectError}
              </p>
            )}
            {!hasProviders && !state.loadingModels && (
              <button className="button primary" onClick={() => setSettingsOpen(true)}>
                Conectar o primeiro provedor
              </button>
            )}
          </Welcome>
        ) : (
          <Transcript
            thread={thread}
            models={listing.models}
            live={state.live[thread.id]}
            running={running}
            approvals={state.approvals[thread.id] ?? []}
            questions={state.questions[thread.id] ?? []}
            toolOutput={state.toolOutput[thread.id]}
            notices={state.notices[thread.id] ?? []}
            error={state.errors[thread.id]}
            onRetry={() => send('')}
            onChangeModel={openPicker}
            onRunCommand={async (command) => {
              const session = await api.terminal.create(thread.id)
              // The terminal is Windows PowerShell 5.1 there, and answers are often written for bash.
              const line = window.uni.platform === 'win32' ? translateForTerminal(command) : command
              await api.terminal.write(session.id, `${line.replace(/\n/g, '\r')}\r`)
              if (activeThreadId.current === session.threadId) setTerminalOpen(true)
            }}
            onReply={quickReply}
          />
        )}

        {withoutProject && (
          <div className="composer">
            <span className="node composer-node" aria-hidden />
            <div className="no-project">
              <span>Esta conversa começou sem projeto, então não pode continuar.</span>
              <button className="button" onClick={openAnotherProject}>
                <FolderOpen size={13} aria-hidden /> Abrir um projeto
              </button>
            </div>
          </div>
        )}

        {thread.workspace !== null && (
          <>
            {compactError && (
              <div className="compact-error" role="alert">
                <span>{compactError}</span>
                <button className="icon-button" aria-label="Dispensar" onClick={() => setCompactError(null)}>×</button>
              </div>
            )}
            {longInfo && (
              <LongConversationNotice info={longInfo} compactBlocked={compactBlocked} onNew={startNew} onCompact={compactNow}
                onDismiss={() => setLongDismissed((current) => ({ ...current, [thread.id]: longInfo.context }))} />
            )}
            <ChangesPanel threadId={thread.id} running={running} version={thread.messages.length} tasks={tasks} />
            <LivePanel
              thread={thread}
              live={state.live[thread.id]}
              running={running}
              approvals={state.approvals[thread.id] ?? []}
              questions={state.questions[thread.id] ?? []}
              queue={queue}
              onContinue={model ? () => send('Continue de onde parou.') : undefined}
              onSendNow={sendQueuedNow}
              onRemove={(index) => updateQueue(queue.filter((_, position) => position !== index))}
            />
            <Composer
              ref={composer}
              model={thread.model ?? (prefs.autoModel ? null : model)}
              autoModel={prefs.autoModel}
              models={listing.models}
              profile={prefs.performanceProfile ?? (prefs.economyMode ? 'economy' : 'balanced')}
              onProfileChange={(performanceProfile) => void store.setPrefs({ performanceProfile, economyMode: performanceProfile === 'economy' })}
              effort={prefs.effort}
              inConversation={inConversation !== null}
              permission={prefs.permissionMode}
              running={running}
              asking={asking}
              hasTools={toolCount > 0}
              skills={skills}
              meter={<ContextMeter messages={thread.messages} models={listing.models} model={modelInfo} effort={prefs.effort}
                compactions={thread.compactions}
                compactBlocked={compactBlocked}
                onCompact={compactNow}
              />}
              onPickModel={openPicker}
              onDraftChange={setPickerDraft}
              onEffortChange={(effort) => void store.setPrefs({ effort })}
              onPermissionChange={(next: PermissionMode) => void store.setPrefs({ permissionMode: next })}
              onSend={send}
              onQueue={(text, attachments) => updateQueue([...queue, { text, attachments }])}
              onStop={() => void api.chat.stop(thread.id)}
            />
          </>
        )}
        {/* Last, so its no-drag area comes after the title bar's drag area. The sidebar's own edge holds the scrollbar. */}
        <ColumnResizer column="sidebar" widths={columnWidths} onChange={saveColumnWidths} compact={{ on: compactSidebar, onChange: setCompactSidebar }} />
      </main>

      {showPanel && <ProjectPanel threadId={thread.id} workspace={thread.workspace!} running={running} commitModel={commitModel} models={listing.models}
        check={prefs.projectChecks?.[thread.workspace!] ?? ''}
        onCheck={(command) => {
          // The patch is shallow: send the whole map, with this project's entry set or removed.
          const { [thread.workspace!]: _previous, ...others } = prefs.projectChecks ?? {}
          void store.setPrefs({ projectChecks: command ? { ...others, [thread.workspace!]: command } : others })
        }}
        onRunScript={async (path) => {
        const session = await api.terminal.create(thread.id, path)
        if (activeThreadId.current === session.threadId) setTerminalOpen(true)
      }}
        onOpenTerminal={async (directory) => {
          const session = await api.terminal.create(thread.id, undefined, directory || undefined)
          if (activeThreadId.current === session.threadId) setTerminalOpen(true)
        }}
        onAskAgent={(text) => composer.current?.prefill(text)}
        onStartConversation={(text) => {
          // An untouched conversation is already a new one, as with "Nova conversa".
          if (thread.messages.length === 0 && !running) {
            composer.current?.prefill(text)
            return
          }
          void store.newThread(model, thread.workspace).then((created) => setPrefillRequest({ threadId: created.id, text }))
        }}
        resizer={<ColumnResizer column="panel" widths={columnWidths} onChange={saveColumnWidths} onClose={() => setPanelOpen(false)} />}
        onClose={() => setPanelOpen(false)} />}

      <TerminalPanel threadId={thread.id} open={showTerminals} projectOpen={showPanel} onToggleProject={() => setPanelOpen(!showPanel)} onClose={() => setTerminalOpen(false)}
        resizer={<ColumnResizer column="terminal" widths={columnWidths} onChange={saveColumnWidths} onClose={() => setTerminalOpen(false)} />} />
      {thread.workspace && (
        <PreviewPanel threadId={thread.id} workspace={thread.workspace} open={showPreview} projectOpen={showPanel} onToggleProject={() => setPanelOpen(!showPanel)}
          onShowTerminal={() => setTerminalOpen(true)} onClose={() => setPreviewOpen(false)}
          resizer={<ColumnResizer column="terminal" label="Largura da prévia" widths={columnWidths} onChange={saveColumnWidths} onClose={() => setPreviewOpen(false)} />} />
      )}

      {pickerOpen && (
        <ModelPicker
          listing={listing}
          loading={state.loadingModels}
          title="Quem continua a conversa?"
          current={model}
          inConversation={inConversation}
          task={taskFrom(thread.messages, listing.models, pickerDraft.text, pickerDraft.hasImages, thread.compactions)}
          auto={{ on: prefs.autoModel, profile: prefs.performanceProfile ?? (prefs.economyMode ? 'economy' : 'balanced'), onSelect: () => void store.setPrefs({ autoModel: true }) }}
          onSelect={chooseModel}
          onRefresh={() => void store.refreshModels(true)}
          onClose={() => {
            setPickerOpen(false)
            composer.current?.focus()
          }}
          onOpenSettings={() => {
            setPickerOpen(false)
            setSettingsOpen(true)
          }}
        />
      )}

      {settingsOpen && (
        <Settings
          initialTab={settingsTab}
          providers={state.providers}
          models={listing.models}
          errors={listing.errors}
          mcp={state.mcp}
          prefs={prefs}
          threadId={thread.id}
          onProviders={store.setProviders}
          onMcp={store.setMcp}
          onPrefs={store.setPrefs}
          onClose={() => {
            setSettingsOpen(false)
            setSettingsTab(undefined)
            composer.current?.focus()
          }}
        />
      )}
    </div>
  )
}
