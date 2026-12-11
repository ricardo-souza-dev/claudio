import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, Notification, safeStorage, session, shell, type IpcMainInvokeEvent } from 'electron'
import type { ApprovalDecision, ApprovalRequest, FileOpenMode, GitAction, ModelRef, PendingState, Protocol, QuestionAnswer, QuestionRequest, SendRequest, UniEvent } from '../shared/types'
import { ActivityLog } from './activity'
import { changesFrom, revertChanges, RestoreStore } from './restore'
import { Runner } from './agent/runner'
import { AttachmentStore } from './attachments'
import { generateCommitMessage } from './commit-message'
import { generatePrDraft } from './pr-draft'
import { openProjectFile } from './file-open'
import { copyEntries, renameEntry, resolveForDelete } from './file-ops'
import { openPage, openPrototype, registerPreviewScheme } from './prototype-window'
import { listPrototypes } from './prototypes'
import { implementRequest } from '../shared/prototypes'
import { cloneRepository, discoverRepositories, GitService } from './git'
import { ModelFactsStore } from './model-facts'
import { ModelDirectory } from './models'
import { Notifier, titleOf } from './notifications'
import { existingFiles, resolveProjectRoot, suggestChecks, suggestProcesses } from './project'
import { SettingsStore, ThreadStore, type Vault } from './store'
import { resolveInside, runCommand, workspaceTools } from './tools/builtin'
import { McpManager, parseMcpJson } from './tools/mcp'
import electronUpdater from 'electron-updater'
import { UpdateService } from './updates'
import { TerminalService } from './terminals'
import { ProcessService } from './processes'
import { PreviewService } from './app-preview'
import { PreviewMemoryStore } from './preview-memory'
import { appTools } from './tools/app-tools'
import { githubTools } from './tools/github-tools'
import { GitHubService } from './github'
import { ReviewDrafts } from './review-drafts'
import { ciFixRequest, commentable, issueBranchName, issueRequest, type ReviewEvent, type ReviewSide } from '../shared/github'
import { isPreviewWidth, previewAddress } from '../shared/app-preview'
import { loadWindowState, trackWindowState } from './window-state'
import { discoverSkills, newSkillText, publicSkill, skillFolders } from './skills'
import { skillTool } from './tools/skill-tool'
import { validSkillName, type SkillSourceId } from '../shared/skills'

const DARK = { background: '#1e1e1e', symbols: '#ececec' }
const LIGHT = { background: '#f7f7f7', symbols: '#1a1a1a' }
const TITLE_BAR_HEIGHT = 40
/** A full typecheck or test run of a large project can take minutes. */
const PROJECT_CHECK_TIMEOUT_MS = 5 * 60_000
/**
 * How long a send waits for MCP servers still connecting, so the run gets their tools and the next
 * one doesn't rewrite the cache. Only right after opening the app or changing servers; a server
 * that takes longer (a first `npx` download, say) is left out of that run, as before.
 */
const MCP_SETTLE_MS = 15_000
/** Panel actions that set local changes aside or put them back. */
const SETS_ASIDE = new Set<GitAction['type'] | undefined>(['stash-and-sync', 'integrate', 'take', 'finish-reapply', 'cancel-reapply'])
const ICON = join(__dirname, '../../resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png')

const vault: Vault = {
  async encrypt(text) {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error('Este sistema não oferece armazenamento seguro, então a chave não foi salva. Use uma variável de ambiente.')
    }
    return (await safeStorage.encryptStringAsync(text)).toString('base64')
  },
  decrypt: async (data) => (await safeStorage.decryptStringAsync(Buffer.from(data, 'base64'))).result
}

let window: BrowserWindow | null = null
/** Run when the main window closes: what lives inside it goes with it. */
const windowClosed: (() => void)[] = []

function palette() {
  return nativeTheme.shouldUseDarkColors ? DARK : LIGHT
}

function createWindow(): void {
  const colors = palette()
  const dataDir = app.getPath('userData')
  // Opens as it was left. The first time it fills the screen, except in an isolated data
  // folder (the end-to-end tests), where a fixed size keeps layouts and screenshots stable.
  const state = loadWindowState(dataDir, { maximized: !process.env.CLAUDIO_DATA_DIR })
  window = new BrowserWindow({
    width: state.bounds?.width ?? 1240,
    height: state.bounds?.height ?? 820,
    ...(state.bounds ? { x: state.bounds.x, y: state.bounds.y } : {}),
    minWidth: 760,
    minHeight: 520,
    show: false,
    icon: ICON,
    backgroundColor: colors.background,
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 14, y: 13 } }
      : { titleBarOverlay: { color: colors.background, symbolColor: colors.symbols, height: TITLE_BAR_HEIGHT } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  trackWindowState(window, dataDir)
  window.once('ready-to-show', () => {
    if (!window) return
    if (state.fullScreen) window.setFullScreen(true)
    else if (state.maximized) window.maximize()
    window.show()
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.on('closed', () => {
    window = null
    for (const hook of windowClosed) hook()
  })

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
}

function emit(event: UniEvent): void {
  window?.webContents.send('uni:event', event)
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const url = event.senderFrame?.url ?? ''
  const devUrl = process.env.ELECTRON_RENDERER_URL
  const trusted = devUrl ? url.startsWith(devUrl) : url.startsWith('file://')
  if (!trusted) throw new Error('Origem não autorizada.')
}

function handle<Args extends unknown[], Result>(channel: string, fn: (...args: Args) => Result | Promise<Result>): void {
  ipcMain.handle(channel, (event, ...args) => {
    assertTrustedSender(event)
    return fn(...(args as Args))
  })
}

async function start(): Promise<void> {
  const dataDir = app.getPath('userData')
  const settings = new SettingsStore(dataDir, vault)
  const threads = new ThreadStore(dataDir)
  await settings.load()
  nativeTheme.themeSource = settings.prefs().theme
  await threads.load()

  const attachments = new AttachmentStore(dataDir)
  const activity = new ActivityLog(dataDir)
  const restore = new RestoreStore(dataDir)
  const facts = new ModelFactsStore(dataDir, undefined, () => emit({ type: 'models-changed' }))
  await facts.load()
  const models = new ModelDirectory(settings, facts)
  const mcp = new McpManager((servers) => emit({ type: 'mcp', servers }))
  for (const server of await settings.mcpServers()) mcp.connect(server)

  // Events reach the screen and, when the window is not in front, the system notifications.
  const notifier = new Notifier({
    enabled: () => settings.prefs().notifications !== false,
    focused: () => window?.isFocused() ?? false,
    title: (threadId) => titleOf(threads.list(), threadId),
    show: ({ title, body, threadId }) => {
      if (!Notification.isSupported()) return
      const notice = new Notification({ title, body, silent: false })
      notice.on('click', () => {
        if (!window) return
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
        emit({ type: 'open-thread', threadId })
      })
      notice.show()
    }
  })
  const emitAndNotify = (event: UniEvent): void => {
    emit(event)
    notifier.observe(event)
  }

  const terminals = new TerminalService(emit)
  handle('terminal.list', () => terminals.list())
  handle('terminal.create', async (threadId: string, scriptPath?: string, directory?: string) => {
    const thread = await threads.get(threadId)
    if (!thread?.workspace) throw new Error('Escolha um projeto antes de abrir um terminal.')
    const terminal = await terminals.create(threadId, thread.workspace, scriptPath, directory)
    const current = await threads.get(threadId)
    if (current?.workspace !== terminal.workspace) {
      terminals.close(terminal.id)
      throw new Error('O projeto mudou enquanto o terminal abria. Tente novamente.')
    }
    return terminal
  })
  handle('terminal.read', (id: string) => terminals.read(id))
  handle('terminal.write', (id: string, data: string) => terminals.write(id, data))
  handle('terminal.resize', (id: string, cols: number, rows: number) => terminals.resize(id, cols, rows))
  handle('terminal.close', (id: string) => terminals.close(id))
  app.on('before-quit', () => terminals.dispose())
  app.on('window-all-closed', () => {
    for (const terminal of terminals.list()) terminals.close(terminal.id)
  })

  // What the preview had, kept for the next time the app opens. Servers are only remembered, never
  // restarted: nothing runs in the background that the person did not start again.
  const previewMemory = new PreviewMemoryStore(dataDir)
  let quitting = false
  const remembering = (event: UniEvent): void => {
    emit(event)
    // Closing the window and quitting end the page and stop the servers: that is not the person's doing.
    if (quitting || !window) return
    if (event.type === 'preview-state') {
      const url = event.state.url && /^https?:\/\//i.test(event.state.url) ? event.state.url : null
      previewMemory.update(event.workspace, { width: event.state.width, ...(url ? { url } : {}) })
    } else if (event.type === 'process-changed' && event.process.origin === 'user') {
      previewMemory.track(event.process.workspace, event.process.command, event.process.status === 'running')
    }
  }
  const processes = new ProcessService(remembering)
  const previews = new PreviewService(() => window, remembering)
  for (const [workspace, saved] of previewMemory.entries()) if (saved.width !== null) previews.setWidth(workspace, saved.width)
  windowClosed.push(() => previews.dispose())
  // On Windows a helper ends each process tree while the app goes on closing, and a server left
  // behind keeps the project folder busy and holds on to the app's own output. So quitting waits for
  // the stop (bounded by its timeout), with the window already gone, and then quits for real.
  let processesStopped = false
  app.on('before-quit', (event) => {
    quitting = true
    previewMemory.flush()
    if (processesStopped) return
    processesStopped = true
    const busy = processes.list().some((info) => info.status === 'running')
    const stopping = processes.dispose()
    if (!busy) return
    event.preventDefault()
    window?.hide()
    void stopping.finally(() => app.quit())
  })
  const previewControl = {
    show: (workspace: string) => emit({ type: 'preview-show', workspace }),
    navigate: (workspace: string, url: string) => previews.navigate(workspace, url),
    reload: (workspace: string) => previews.reload(workspace),
    state: (workspace: string) => previews.state(workspace),
    logs: (workspace: string, all?: boolean) => previews.logs(workspace, all),
    setWidth: (workspace: string, width: number | null) => previews.setWidth(workspace, width),
    capture: (workspace: string) => previews.capture(workspace)
  }

  // Kept with their conversation and request, so a reloaded window can show them again.
  const pendingApprovals = new Map<string, { threadId: string; request: ApprovalRequest; finish: (decision: ApprovalDecision) => void }>()
  const pendingQuestions = new Map<string, { threadId: string; request: QuestionRequest; finish: (answers: QuestionAnswer[] | null) => void }>()

  // Tests stand in for the GitHub CLI with a script of their own.
  const ghCommand = process.env.CLAUDIO_GH_COMMAND ? (JSON.parse(process.env.CLAUDIO_GH_COMMAND) as string[]) : undefined
  const drafts = new ReviewDrafts(join(dataDir, 'review-drafts.json'), emit)

  // The person's own folder, where ~/.agents/skills and ~/.claude/skills live. The tests point it elsewhere.
  const home = process.env.CLAUDIO_HOME_DIR || homedir()
  const skillsFor = (workspace: string | null) => discoverSkills(skillFolders(dataDir, home, workspace), settings.prefs())
  const toolsFor = (workspace: string | null) => [
    ...(workspace
      ? [
          ...workspaceTools(workspace, restore), ...appTools(workspace, processes, previewControl), ...githubTools(workspace, new GitHubService(workspace, ghCommand), drafts),
          skillTool(() => skillsFor(workspace))
        ]
      : []),
    ...mcp.tools()
  ]

  const runner = new Runner({
    resolveModel: (ref) => models.resolve(ref),
    toolsFor,
    toolsReady: (signal) => mcp.settled(MCP_SETTLE_MS, signal),
    memory: () => settings.prefs().memory,
    skills: skillsFor,
    emit: emitAndNotify,
    save: (thread) => threads.save(thread),
    saveAttachments: (files) => attachments.save(files),
    loadAttachments: (messages, model) => attachments.load(messages, model),
    activity: (threadId, entry) => void activity.record(threadId, entry),
    projectCheck: (workspace) => settings.prefs().projectChecks?.[workspace],
    runCheck: (command, workspace, signal) => runCommand(command, workspace, PROJECT_CHECK_TIMEOUT_MS, signal),
    recordSpeed: (ref, firstTokenMs, generatingMs, outputTokens) => settings.recordSpeed(ref, firstTokenMs, generatingMs, outputTokens),
    requestApproval: (threadId: string, request: ApprovalRequest, signal: AbortSignal) =>
      new Promise<ApprovalDecision>((resolve) => {
        const finish = (decision: ApprovalDecision): void => {
          pendingApprovals.delete(request.id)
          signal.removeEventListener('abort', onAbort)
          emit({ type: 'approval-done', threadId, id: request.id })
          resolve(decision)
        }
        const onAbort = (): void => finish('deny')
        signal.addEventListener('abort', onAbort, { once: true })
        pendingApprovals.set(request.id, { threadId, request, finish })
        emitAndNotify({ type: 'approval', threadId, approval: request })
      }),
    askUser: (threadId: string, request: QuestionRequest, signal: AbortSignal) =>
      new Promise<QuestionAnswer[] | null>((resolve) => {
        const finish = (answers: QuestionAnswer[] | null): void => {
          pendingQuestions.delete(request.id)
          signal.removeEventListener('abort', onAbort)
          emit({ type: 'question-done', threadId, id: request.id })
          resolve(answers)
        }
        const onAbort = (): void => finish(null)
        signal.addEventListener('abort', onAbort, { once: true })
        pendingQuestions.set(request.id, { threadId, request, finish })
        emitAndNotify({ type: 'question', threadId, request })
      })
  })

  const updates = new UpdateService(electronUpdater.autoUpdater, app.getVersion(), app.isPackaged && process.platform === 'win32', () => runner.hasActiveRuns, (status) => emit({ type: 'update', status }))
  handle('updates.status', () => updates.status())
  handle('updates.check', () => updates.check())
  handle('updates.download', () => updates.download())
  handle('updates.install', () => updates.install())
  if (app.isPackaged && process.platform === 'win32') {
    const initial = setTimeout(() => void updates.check(), 20_000)
    const periodic = setInterval(() => void updates.check(), 6 * 60 * 60 * 1000)
    app.on('before-quit', () => { clearTimeout(initial); clearInterval(periodic) })
  }

  handle('prefs.get', () => settings.prefs())
  handle('prefs.set', async (patch: Parameters<SettingsStore['setPrefs']>[0]) => {
    const prefs = await settings.setPrefs(patch)
    if (patch.priceOverrides) emit({ type: 'models-changed' })
    nativeTheme.themeSource = prefs.theme
    return prefs
  })

  handle('providers.list', () => settings.providers())
  handle('providers.setKey', async (id: string, key: string | null) => {
    await settings.setKey(id, key)
    models.invalidate(id)
    return settings.providers()
  })
  handle('providers.setBaseUrl', async (id: string, baseUrl: string | null) => {
    await settings.setBaseUrl(id, baseUrl)
    models.invalidate(id)
    return settings.providers()
  })
  handle('providers.addCustom', async (input: { name: string; protocol: Protocol; baseUrl: string; key?: string }) => {
    await settings.addCustom(input)
    return settings.providers()
  })
  handle('providers.removeCustom', async (id: string) => {
    await settings.removeCustom(id)
    models.invalidate(id)
    return settings.providers()
  })
  handle('providers.test', (id: string) => models.test(id))
  handle('models.list', (refresh?: boolean) => models.list(refresh))

  handle('threads.list', () => threads.list())
  handle('threads.get', (id: string) => threads.get(id))
  handle('threads.create', async (workspace: string | null, model: ModelRef | null) => {
    // A project that was moved or deleted sends the new conversation back to the project chooser.
    const root = workspace ? await resolveProjectRoot(workspace).catch(() => null) : null
    return threads.create(root, model)
  })
  handle('threads.remove', async (id: string) => {
    runner.stop(id)
    terminals.closeThread(id)
    await threads.remove(id)
    await activity.remove(id)
    return threads.list()
  })
  // Archiving only takes the conversation out of the list: files, activity log and spending stay.
  handle('threads.setArchived', async (id: string, archived: boolean) => {
    const thread = await threads.get(id)
    if (!thread) throw new Error('Conversa não encontrada.')
    const archive = archived === true
    if (archive && runner.isRunning(id)) throw new Error('Pare a execução antes de arquivar esta conversa.')
    if (archive) thread.archivedAt = Date.now()
    else delete thread.archivedAt
    await threads.save(thread)
    return threads.list()
  })
  handle('threads.rename', async (id: string, title: string) => {
    const thread = await threads.get(id)
    if (!thread || !title.trim()) return
    thread.title = title.trim().slice(0, 120)
    await threads.save(thread)
    emit({ type: 'threads', threads: threads.list() })
  })
  handle('threads.setWorkspace', async (id: string, workspace: string | null) => {
    const thread = await threads.get(id)
    if (!thread) throw new Error('Conversa não encontrada.')
    // The folder is part of the frozen context the models were told about.
    if (thread.system !== null) throw new Error('O projeto só pode mudar antes da primeira mensagem.')
    const nextWorkspace = workspace ? await resolveProjectRoot(workspace) : null
    if (nextWorkspace !== thread.workspace) terminals.closeThread(id)
    thread.workspace = nextWorkspace
    await threads.save(thread)
    return thread
  })
  handle('threads.setModel', async (id: string, model: ModelRef) => {
    const thread = await threads.get(id)
    if (!thread) return
    thread.model = model
    await threads.save(thread)
  })

  handle('chat.send', async (request: SendRequest) => {
    const thread = await threads.get(request.threadId)
    if (!thread) throw new Error('Conversa não encontrada.')
    if (!thread.workspace) throw new Error('Toda conversa precisa de um projeto. Abra uma conversa nova em uma pasta.')
    await resolveProjectRoot(thread.workspace)
    if (updates.isInstalling) throw new Error('O Claudio está reiniciando para atualizar. Aguarde a reabertura.')
    if (runner.isRunning(thread.id)) throw new Error('Esta conversa já está em andamento.')
    // Writing in an archived conversation means it is in use again. The run saves the thread.
    delete thread.archivedAt
    void runner.send(thread, request).then(() => emit({ type: 'threads', threads: threads.list() }))
  })
  handle('spending.list', () => threads.spendRecords())
  handle('activity.list', async (threadId: string) => (await activity.read(threadId)).slice(-2000))
  handle('restore.list', async (threadId: string) => changesFrom(await activity.read(threadId)))
  handle('restore.revert', async (threadId: string, changeIds?: string[]) => {
    if (runner.isRunning(threadId)) throw new Error('Pare a execução antes de desfazer alterações.')
    const thread = await threads.get(threadId)
    if (!thread?.workspace) throw new Error('Esta conversa não tem pasta de projeto.')
    const wanted = changeIds ? new Set(changeIds) : null
    const changes = changesFrom(await activity.read(threadId)).filter((change) => !wanted || wanted.has(change.id))
    return revertChanges(thread.workspace, restore, changes, (entry) => void activity.record(threadId, entry))
  })
  handle('chat.compact', async (threadId: string, model: ModelRef) => {
    const thread = await threads.get(threadId)
    if (!thread) throw new Error('Conversa não encontrada.')
    await runner.compact(thread, model)
    emit({ type: 'threads', threads: threads.list() })
  })
  handle('chat.stop', (threadId: string) => runner.stop(threadId))
  handle('chat.respond', (_threadId: string, approvalId: string, decision: ApprovalDecision) => {
    pendingApprovals.get(approvalId)?.finish(decision)
  })
  handle('chat.pending', (): PendingState => {
    const state: PendingState = { running: runner.runningIds, approvals: {}, questions: {} }
    for (const { threadId, request } of pendingApprovals.values()) (state.approvals[threadId] ??= []).push(request)
    for (const { threadId, request } of pendingQuestions.values()) (state.questions[threadId] ??= []).push(request)
    return state
  })
  handle('chat.answer', (_threadId: string, requestId: string, answers: unknown) => {
    // Only lists of words go back to the model, whatever the page sends.
    const clean = Array.isArray(answers)
      ? answers.map((answer: { chosen?: unknown; other?: unknown } | null) => ({
          chosen: Array.isArray(answer?.chosen) ? answer.chosen.map(String) : [],
          ...(typeof answer?.other === 'string' ? { other: answer.other } : {})
        }))
      : null
    pendingQuestions.get(requestId)?.finish(clean)
  })

  // Each request names a conversation, and the project folder comes from it, not from the page.
  const workspaceOf = async (threadId: string): Promise<string> => {
    const thread = await threads.get(threadId)
    if (!thread?.workspace) throw new Error('Esta conversa não tem um projeto.')
    return thread.workspace
  }
  const gitFor = async (threadId: string, repo = ''): Promise<GitService> => {
    const workspace = await workspaceOf(threadId)
    return new GitService(repo ? await resolveInside(workspace, repo) : workspace, ghCommand)
  }
  const rootFor = async (threadId: string, repo = ''): Promise<string> => {
    const workspace = await workspaceOf(threadId)
    return repo ? resolveInside(workspace, repo) : workspace
  }
  const githubFor = async (threadId: string, repo = ''): Promise<GitHubService> => new GitHubService(await rootFor(threadId, repo), ghCommand)
  handle('attachments.preview', (ref: string) => attachments.preview(ref))
  handle('project.repos', async (threadId: string) => discoverRepositories(await workspaceOf(threadId)))
  handle('project.git', async (threadId: string, repo: string) => (await gitFor(threadId, repo)).status())
  handle('project.act', async (threadId: string, repo: string, action: GitAction) => {
    // These move many files at once: an agent editing them at the same time would lose work.
    if (SETS_ASIDE.has(action?.type) && runner.isRunning(threadId)) {
      throw new Error('Espere o agente terminar, ou interrompa a execução, antes de guardar ou reaplicar alterações.')
    }
    const git = await gitFor(threadId, repo)
    await git.act(action)
    return git.status()
  })
  handle('project.diff', async (threadId: string, repo: string, file: string, staged: boolean) => (await gitFor(threadId, repo)).diff(file, staged))
  handle('project.prs', async (threadId: string, repo: string) => (await gitFor(threadId, repo)).pullRequests())
  handle('project.createPr', async (threadId: string, repo: string, input: { title: string; body: string }) => (await gitFor(threadId, repo)).createPullRequest(input))
  handle('project.checkoutPr', async (threadId: string, repo: string, number: number) => {
    const git = await gitFor(threadId, repo)
    await git.checkoutPullRequest(number)
    return git.status()
  })
  // GitHub through the person's own CLI login. Drafts only leave this computer through publishReview,
  // which runs on the person's click: the agent reads and drafts, never publishes.
  const busyIn = async (workspace: string): Promise<boolean> => {
    for (const id of runner.runningIds) if ((await threads.get(id))?.workspace === workspace) return true
    return false
  }
  const prNumberOf = (value: unknown): number => {
    const number = Number(value)
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error('Pedido inválido.')
    return number
  }
  handle('github.ci', async (threadId: string, repo: string) => (await githubFor(threadId, repo)).ci())
  handle('github.ciFix', async (threadId: string, repo: string, runId: number) => {
    const github = await githubFor(threadId, repo)
    const id = prNumberOf(runId)
    const [run, log, head] = await Promise.all([github.run(id), github.failedLog(id), github.head()])
    return ciFixRequest(run, log, head.sha)
  })
  handle('github.issues', async (threadId: string, repo: string) => (await githubFor(threadId, repo)).issues())
  handle('github.startIssue', async (threadId: string, repo: string, number: number) => {
    // Switching branches under an agent that is editing would put its work on the wrong branch.
    if (await busyIn(await workspaceOf(threadId))) throw new Error('Espere o agente terminar, ou interrompa a execução, antes de trocar de branch.')
    const issue = await (await githubFor(threadId, repo)).issue(prNumberOf(number))
    const branch = issueBranchName(issue.number, issue.title)
    const git = await gitFor(threadId, repo)
    const exists = (await git.status()).branches.some((entry) => entry.name === branch && !entry.remote)
    await git.act(exists ? { type: 'switch', branch } : { type: 'create-branch', branch })
    return { branch, created: !exists, text: issueRequest(issue, branch, !exists, repo), status: await git.status() }
  })
  handle('github.review', async (threadId: string, repo: string, number: number) => {
    const root = await rootFor(threadId, repo)
    const review = await new GitHubService(root, ghCommand).review(prNumberOf(number))
    return { ...review, drafts: await drafts.list(root, review.number) }
  })
  handle('github.draftCounts', async (threadId: string, repo: string) => drafts.counts(await rootFor(threadId, repo)))
  handle('github.drafts', async (threadId: string, repo: string, number: number) => drafts.list(await rootFor(threadId, repo), prNumberOf(number)))
  handle('github.addDraft', async (threadId: string, repo: string, number: number, input: { path: string; line: number; side: ReviewSide; body: string }) => {
    if (!input || typeof input.path !== 'string') throw new Error('Pedido inválido.')
    await drafts.add(await rootFor(threadId, repo), prNumberOf(number), input, 'person', 'você')
  })
  handle('github.updateDraft', async (threadId: string, repo: string, number: number, id: string, body: string) => drafts.update(await rootFor(threadId, repo), prNumberOf(number), String(id), String(body ?? '')))
  handle('github.removeDraft', async (threadId: string, repo: string, number: number, id: string) => drafts.remove(await rootFor(threadId, repo), prNumberOf(number), String(id)))
  handle('github.publishReview', async (threadId: string, repo: string, number: number, input: { body: string; event: ReviewEvent }) => {
    if (!input || !['COMMENT', 'APPROVE', 'REQUEST_CHANGES'].includes(input.event)) throw new Error('Pedido inválido.')
    const root = await rootFor(threadId, repo)
    const github = new GitHubService(root, ghCommand)
    const pr = prNumberOf(number)
    // Read again: the comments have to land on lines of the PR as it is now.
    const [review, pending] = await Promise.all([github.review(pr), drafts.list(root, pr)])
    const stale = pending.filter((draft) => {
      const file = review.files.find((entry) => entry.path === draft.path)
      return !file || draft.line === null || !commentable(file, draft.line, draft.side)
    })
    if (stale.length > 0) {
      const where = stale.map((draft) => `${draft.path}:${draft.line}`).join(', ')
      throw new Error(`O PR mudou e ${stale.length === 1 ? 'um comentário está numa linha' : `${stale.length} comentários estão em linhas`} que não ${stale.length === 1 ? 'faz' : 'fazem'} mais parte dele (${where}). Remova ${stale.length === 1 ? 'esse comentário' : 'esses comentários'} antes de publicar.`)
    }
    const url = await github.publishReview(pr, {
      body: String(input.body ?? ''),
      event: input.event,
      commitId: review.headSha,
      comments: pending.map((draft) => ({ path: draft.path, line: draft.line!, side: draft.side, body: draft.body }))
    })
    await drafts.clear(root, pr, pending.map((draft) => draft.id))
    return url
  })
  handle('project.commitMessage', async (threadId: string, repo: string, ref: ModelRef) => {
    const changes = await (await gitFor(threadId, repo)).changesForMessage()
    const { adapter, info } = await models.resolve(ref)
    return generateCommitMessage(adapter, info, changes)
  })
  // A model writes the title and description from the branch, and the PR is opened: the whole path in one click.
  handle('project.magicPr', async (threadId: string, repo: string, ref: ModelRef) => {
    const git = await gitFor(threadId, repo)
    const changes = await git.changesForPr()
    const { adapter, info } = await models.resolve(ref)
    return git.createPullRequest(await generatePrDraft(adapter, info, changes))
  })
  handle('project.directory', async (threadId: string, directory: string) => (await gitFor(threadId)).listDirectory(directory))
  handle('project.files', async (threadId: string) => (await gitFor(threadId)).searchFiles())
  handle('project.checkSuggestions', async (threadId: string) => suggestChecks(await workspaceOf(threadId)))
  handle('project.read', async (threadId: string, file: string) => (await gitFor(threadId)).read(file))
  handle('project.image', async (threadId: string, file: string) => (await gitFor(threadId)).image(file))
  // Only on the person's click in the file viewer: models write through their own tools, with approval.
  handle('project.write', async (threadId: string, file: string, text: string, baseHash: string) => (await gitFor(threadId)).write(file, text, baseHash))
  handle('project.existingFiles', async (threadId: string, paths: unknown) => existingFiles(await workspaceOf(threadId), paths))
  handle('project.open', async (threadId: string, file: string, mode: FileOpenMode) => {
    if (typeof file !== 'string' || !['preview', 'external', 'folder'].includes(mode)) throw new Error('Pedido inválido.')
    const resolved = await resolveInside(await workspaceOf(threadId), file)
    await openProjectFile(resolved, mode, { icon: ICON, background: palette().background })
  })
  // The file tree's own edits. An agent working in the same folder would lose or overwrite files under them.
  const editFiles = async <T>(threadId: string, work: (root: string) => Promise<T>): Promise<T> => {
    if (runner.isRunning(threadId)) throw new Error('Espere o agente terminar, ou interrompa a execução, antes de renomear, copiar ou excluir arquivos.')
    return work(await workspaceOf(threadId))
  }
  handle('project.renameEntry', (threadId: string, file: string, name: string) => editFiles(threadId, (root) => renameEntry(root, file, name)))
  handle('project.copyEntries', (threadId: string, files: string[], directory: string) => editFiles(threadId, (root) => copyEntries(root, files, directory)))
  // To the trash, so it can be taken back: nothing here deletes for good.
  handle('project.trashEntry', (threadId: string, file: string) =>
    editFiles(threadId, async (root) => {
      await shell.trashItem(await resolveForDelete(root, file))
    })
  )
  handle('project.prototypes', async (threadId: string) => listPrototypes(await workspaceOf(threadId)))
  handle('project.openPrototype', async (threadId: string, file: string) => {
    if (typeof file !== 'string') throw new Error('Pedido inválido.')
    await openPrototype(threadId, await workspaceOf(threadId), file, {
      icon: ICON,
      background: palette().background,
      barPreload: join(__dirname, '../preload/prototype-bar.js'),
      // The request waits in the message box: the person reviews it before anything is sent.
      onImplement: (target, prototype) => {
        void (async () => {
          const workspace = await workspaceOf(target).catch(() => null)
          if (!workspace || !window) return
          const { screens } = await listPrototypes(workspace)
          const design = screens.find((screen) => screen.path === prototype)?.design ?? null
          if (window.isMinimized()) window.restore()
          window.show()
          window.focus()
          emit({ type: 'prefill', threadId: target, text: implementRequest(prototype, design) })
        })()
      }
    })
  })
  // Any other HTML of the project: the same isolated window, without "Implementar no projeto".
  handle('project.openPage', async (threadId: string, file: string) => {
    await openPage(threadId, await workspaceOf(threadId), file, {
      icon: ICON,
      background: palette().background,
      barPreload: join(__dirname, '../preload/prototype-bar.js')
    })
  })

  // Processes and the preview belong to the project: the folder comes from the conversation.
  handle('processes.list', async (threadId: string) => processes.list(await workspaceOf(threadId)))
  handle('processes.start', async (threadId: string, command: string) => processes.start(await workspaceOf(threadId), String(command ?? ''), 'user'))
  handle('processes.stop', (id: string) => processes.stop(id))
  handle('processes.restart', (id: string) => processes.restart(id))
  handle('processes.remove', (id: string) => processes.remove(id))
  handle('processes.read', (id: string) => processes.read(id))
  // The servers left running last time come first, one click from running again.
  handle('processes.suggestions', async (threadId: string) => {
    const workspace = await workspaceOf(threadId)
    const before = previewMemory.get(workspace).commands.reverse()
    return [...new Set([...before, ...(await suggestProcesses(workspace))])]
  })
  handle('preview.remembered', async (threadId: string) => {
    const { open, url, commands } = previewMemory.get(await workspaceOf(threadId))
    return { open, url, commands }
  })
  handle('preview.setOpen', async (threadId: string, open: unknown) => {
    previewMemory.update(await workspaceOf(threadId), { open: open === true })
  })
  handle('preview.state', async (threadId: string) => previews.state(await workspaceOf(threadId)))
  handle('preview.open', async (threadId: string, typed: string) => {
    const url = typeof typed === 'string' ? previewAddress(typed) : null
    if (!url) throw new Error('Digite um endereço http ou https, como localhost:5173.')
    return previews.navigate(await workspaceOf(threadId), url)
  })
  handle('preview.reload', async (threadId: string) => previews.reload(await workspaceOf(threadId)))
  handle('preview.back', async (threadId: string) => previews.back(await workspaceOf(threadId)))
  handle('preview.forward', async (threadId: string) => previews.forward(await workspaceOf(threadId)))
  handle('preview.setWidth', async (threadId: string, width: unknown) => {
    if (!isPreviewWidth(width)) throw new Error('Largura inválida.')
    return previews.setWidth(await workspaceOf(threadId), width)
  })
  handle('preview.place', async (threadId: string, area: unknown) => {
    const valid = area && typeof area === 'object' && ['x', 'y', 'width', 'height'].every((key) => Number.isFinite((area as Record<string, unknown>)[key]))
    const workspace = await workspaceOf(threadId).catch(() => null)
    if (workspace) previews.place(workspace, valid ? (area as Electron.Rectangle) : null)
  })
  handle('preview.logs', async (threadId: string) => previews.logs(await workspaceOf(threadId), true))
  handle('preview.clearLogs', async (threadId: string) => previews.clearLogs(await workspaceOf(threadId)))
  handle('preview.openExternal', async (threadId: string) => {
    const url = previews.state(await workspaceOf(threadId)).url
    if (url && /^https?:\/\//i.test(url)) await shell.openExternal(url)
  })

  handle('mcp.list', () => mcp.status())
  handle('mcp.add', async (json: string) => {
    const incoming = parseMcpJson(json)
    const kept = (await settings.mcpServers()).filter((server) => !incoming.some((entry) => entry.name === server.name))
    await settings.setMcpServers([...kept, ...incoming])
    for (const server of incoming) mcp.connect(server)
    return mcp.status()
  })
  handle('mcp.remove', async (name: string) => {
    await settings.setMcpServers((await settings.mcpServers()).filter((server) => server.name !== name))
    await mcp.remove(name)
    return mcp.status()
  })
  handle('mcp.reconnect', async (name: string) => {
    const server = (await settings.mcpServers()).find((entry) => entry.name === name)
    if (server) mcp.connect(server)
    return mcp.status()
  })

  // The project comes from the conversation, never from the screen, as with every project call.
  const skillWorkspace = async (threadId: string | null): Promise<string | null> => (threadId ? ((await threads.get(threadId))?.workspace ?? null) : null)
  handle('skills.list', async (threadId: string | null) => (await skillsFor(await skillWorkspace(threadId))).map(publicSkill))
  handle('skills.create', async (name: string) => {
    if (typeof name !== 'string' || !validSkillName(name)) throw new Error('Use letras minúsculas, números e hífens, com até 64 caracteres.')
    const dir = join(dataDir, 'skills', name)
    const file = join(dir, 'SKILL.md')
    await mkdir(dir, { recursive: true })
    // `wx` fails if the file exists: a skill of the same name is never overwritten.
    await writeFile(file, newSkillText(name), { encoding: 'utf8', flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
      throw new Error(error.code === 'EEXIST' ? `Já existe uma skill ${name}.` : error.message)
    })
    const problem = await shell.openPath(file)
    if (problem) throw new Error(`A skill foi criada, mas não abriu: ${problem}`)
  })
  handle('skills.open', async (threadId: string | null, source: SkillSourceId, name: string) => {
    const skill = (await skillsFor(await skillWorkspace(threadId))).find((entry) => entry.source === source && entry.name === name)
    if (!skill) throw new Error('Skill não encontrada.')
    const problem = await shell.openPath(join(skill.dir, 'SKILL.md'))
    if (problem) throw new Error(problem)
  })

  handle('system.pickFolder', async () => {
    const options: Electron.OpenDialogOptions = { title: 'Escolha a pasta do projeto', properties: ['openDirectory'] }
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  // The person picks where the new folder goes; the address is only ever an argv entry after `--`.
  handle('system.cloneRepository', async (url: string) => {
    const options: Electron.OpenDialogOptions = { title: 'Escolha onde criar a pasta do repositório', properties: ['openDirectory', 'createDirectory'] }
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    const parent = result.canceled ? null : result.filePaths[0]
    return parent ? cloneRepository(String(url), parent) : null
  })
  handle('system.openExternal', async (url: string) => {
    if (/^https?:\/\//i.test(url)) await shell.openExternal(url)
  })
  handle('system.copyText', (text: string) => {
    if (typeof text !== 'string') throw new Error('Texto inválido para copiar.')
    clipboard.writeText(text)
  })
  handle('system.toolCount', (workspace: string | null) => toolsFor(workspace).length)

  nativeTheme.on('updated', () => {
    const colors = palette()
    window?.setBackgroundColor(colors.background)
    if (process.platform !== 'darwin') {
      window?.setTitleBarOverlay({ color: colors.background, symbolColor: colors.symbols, height: TITLE_BAR_HEIGHT })
    }
  })

  app.on('before-quit', () => {
    runner.stopAll()
    void mcp.closeAll()
  })

  createWindow()
}

// Lets a separate data folder run in isolation, as the end-to-end tests do.
if (process.env.CLAUDIO_DATA_DIR) app.setPath('userData', process.env.CLAUDIO_DATA_DIR)
// The prototype preview's own scheme has to be known before the app is ready.
registerPreviewScheme()

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  // Gives the taskbar its own entry for this app, instead of grouping it with other Electron apps.
  if (process.platform === 'win32') app.setAppUserModelId('dev.claudio.app')
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('activate', () => {
    if (!window) createWindow()
  })
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    if (process.platform === 'darwin') app.dock?.setIcon(ICON)
    return start()
  })
}
