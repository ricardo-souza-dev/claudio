// The canonical model of a conversation. Every provider adapter translates to
// and from these types, which is what lets one thread pass between models.

import type { ActivityEntry } from './activity'
import type { PreviewLog, PreviewState } from './app-preview'
import type { ProcessInfo } from './processes'
import type { CheckState, CiListing, IssueListing, PrReview, ReviewComment, ReviewEvent, ReviewSide } from './github'
import type { PrototypeListing } from './prototypes'
import type { SkillInfo, SkillSourceId } from './skills'
import type { SpendData } from './spending'

export type Protocol = 'anthropic' | 'openai-responses' | 'openai-chat' | 'gemini'

export interface ModelRef {
  provider: string
  id: string
}

/** How hard a model should work, from fastest and cheapest to most thorough. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORT_LEVELS)[number]

/** The strongest supported level that doesn't exceed the one asked for. */
export function clampEffort(wanted: Effort, supported: readonly Effort[]): Effort | undefined {
  const rank = EFFORT_LEVELS.indexOf(wanted)
  return supported.filter((level) => EFFORT_LEVELS.indexOf(level) <= rank).at(-1) ?? supported[0]
}

/** US dollars per million tokens. */
export interface ModelPricing {
  input: number
  output: number
  cacheRead?: number
  /** Writing a prompt to the cache, where the provider charges for it (Anthropic and OpenAI from GPT-5.6 do). */
  cacheWrite?: number
  /** Dearer prices that apply once the prompt is larger than `above` tokens. Ascending. */
  tiers?: PriceTier[]
}

export interface PriceTier {
  /** The tier applies when the prompt has more tokens than this. */
  above: number
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
}

export interface ModelInfo extends ModelRef {
  label: string
  providerName: string
  contextWindow?: number
  maxOutput?: number
  /** The model can stream a readable summary of its reasoning. */
  thinking?: boolean
  /** Effort levels the model accepts, weakest first. */
  efforts?: Effort[]
  pricing?: ModelPricing
  reasoning?: boolean
  supportsTools?: boolean
  imageInput?: boolean
  released?: string
  /** Measured on this computer, from this model's earlier answers. */
  speed?: ModelSpeed
}

export interface ModelSpeed {
  tokensPerSecond: number
  firstTokenMs: number
}

export interface PlanItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface Usage {
  input: number
  output: number
  cached?: number
  /** Prompt tokens written to the cache. Counted inside `input`, and dearer than plain input on Anthropic and on OpenAI from GPT-5.6. */
  cacheWrite?: number
  /** Output tokens the model spent reasoning, counted inside `output`, when the provider reports them. */
  reasoning?: number
}

export type StopReason = 'end' | 'tool_use' | 'length' | 'refusal' | 'aborted' | 'error'

export interface TextPart {
  /** App-authored mode context; render a localized label, but replay the original text. */
  appContext?: 'plan' | 'compact' | 'check' | 'skill'
  /** With `appContext: 'skill'`: the skill the person ran with /name, whose instructions are the text. */
  skill?: string
  type: 'text'
  text: string
}
export interface ReasoningPart {
  type: 'reasoning'
  text: string
}
export interface ToolCallPart {
  type: 'tool_call'
  id: string
  name: string
  input: unknown
  /** Set when the model produced arguments that could not be parsed. */
  invalid?: string
}
export interface ToolResultPart {
  type: 'tool_result'
  callId: string
  name: string
  content: string
  isError?: boolean
  /** Stopped by the user or by the permission mode, rather than failing. */
  denied?: boolean
  /** Images the tool returned (a capture of the preview), stored like attachments. */
  images?: AttachmentPart[]
}
/** A file the user attached. The bytes live on disk under `ref`, and `data` is only filled in to send. */
export interface AttachmentPart {
  type: 'attachment'
  name: string
  mediaType: string
  size: number
  ref: string
  data?: string
}
export type Part = TextPart | ReasoningPart | ToolCallPart | ToolResultPart | AttachmentPart

/** A file on its way from the message box, as base64. */
export interface OutgoingAttachment {
  name: string
  mediaType: string
  data: string
}

export interface Message {
  id: string
  role: 'user' | 'assistant' | 'tool'
  parts: Part[]
  createdAt: number
  /** The model that actually wrote this message. */
  model?: ModelRef
  usage?: Usage
  stop?: StopReason
  /**
   * The provider's own wire format, replayed verbatim when the same provider
   * (and for some protocols, the same model) continues the thread. It carries
   * what the canonical parts cannot: signed thinking and encrypted reasoning.
   */
  raw?: { provider: string; model: string; data: unknown }
  /** Only in the saved file: where `raw` lives (`raw/<ref>.json`). The store puts it back on load. */
  rawRef?: string
  /** A refused turn is shown to the user but never replayed to any model. */
  excluded?: boolean
}

/**
 * The older part of a conversation, replaced by a summary in what models receive. Messages are
 * never removed or changed: the history only grows, and this only says what to send instead.
 */
export interface Compaction {
  /** Messages [0, upTo) are covered by the summary. Always the start of a user message. */
  upTo: number
  summary: string
  createdAt: number
  /** How many messages the conversation had when this was made. */
  messageCount: number
  model: ModelRef
  /** What the summary call itself used, so it counts toward cost. */
  usage?: Usage
  /** Rough size of what the next request carries, until a real response says otherwise. */
  contextAfter: number
}

export interface Thread {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  workspace: string | null
  model: ModelRef | null
  /** Rendered once at the first send and then frozen, so every model sees the same bytes. */
  system: string | null
  contextFiles: string[]
  /** Tools the user allowed for the rest of this conversation. */
  allowedTools: string[]
  /** MCP servers whose every tool the user allowed for the rest of this conversation. Absent in older ones. */
  allowedServers?: string[]
  /** The skills listed in `system`, frozen with it. Absent in conversations older than skills. */
  skills?: string[]
  messages: Message[]
  /** Oldest first, the last one in force. See Compaction. */
  compactions?: Compaction[]
  /** The task list the current model keeps while it works. Never sent back to models. */
  plan?: PlanItem[]
  /** Completed executions, separate from the append-only provider history. */
  runs?: { assistantIds: string[]; durationMs: number }[]
  /** Last execution outcome, separate from provider messages (which remain append-only). */
  lastRun?: 'completed' | 'aborted' | 'error'
  /** Why a completed run stopped before the model said it was done. Cleared by the next run. */
  lastRunStop?: RunStop
  /** When the person archived it: out of the project list, with everything kept. Sending a message brings it back. */
  archivedAt?: number
}

/** Model turns one run may take before it stops and waits for the person. */
export const MAX_AGENT_STEPS = 40

/** A run that ended well but before the model finished: it used all of MAX_AGENT_STEPS. */
export type RunStop = 'step-limit'

export interface ThreadSummary {
  id: string
  title: string
  updatedAt: number
  workspace: string | null
  archived?: boolean
}

/** What the sidebar needs of a conversation. Main and renderer build it the same way. */
export function summaryOf(thread: Thread): ThreadSummary {
  return { id: thread.id, title: thread.title, updatedAt: thread.updatedAt, workspace: thread.workspace, ...(thread.archivedAt ? { archived: true } : {}) }
}

export type PermissionMode = 'ask' | 'auto-edit' | 'read-only' | 'auto' | 'plan' | 'bypass'
export type Risk = 'read' | 'sensitive' | 'write' | 'exec' | 'external'
/** `allow-server`: every tool of the request's MCP server, for the rest of the conversation. */
export type ApprovalDecision = 'allow' | 'allow-always' | 'allow-server' | 'deny'

export type ApprovalPreview =
  | { kind: 'command'; command: string; cwd?: string }
  | { kind: 'edit'; path: string; before: string; after: string }
  | { kind: 'write'; path: string; content: string; truncated: boolean }
  | { kind: 'path'; path: string }
  | { kind: 'json'; json: string }
  | { kind: 'plan'; text: string }

export interface ApprovalRequest {
  id: string
  callId: string
  tool: string
  /** The MCP server the tool comes from, when it is one: lets the person allow all of its tools. */
  server?: string
  risk: Risk
  preview: ApprovalPreview
}

export interface QuestionOption {
  label: string
  description?: string
}

export interface Question {
  question: string
  options: QuestionOption[]
  /** More than one option can be chosen. */
  multiple?: boolean
}

/** Questions a model asks with options to click, instead of in the text of its reply. */
export interface QuestionRequest {
  id: string
  callId: string
  questions: Question[]
}

/** Runs in progress and what they wait on, by conversation. */
export interface PendingState {
  running: string[]
  approvals: Record<string, ApprovalRequest[]>
  questions: Record<string, QuestionRequest[]>
}

/** One per question, in order: the options chosen and, when written, the person's own words. */
export interface QuestionAnswer {
  chosen: string[]
  other?: string
}

export type SendRequest = {
  threadId: string
  /** Empty means: run again from the last user message. */
  text: string
  permissionMode: PermissionMode
  /** Null or absent leaves the choice to the model's own default. */
  effort?: Effort | null
  /** Ask the model to keep prose very short while preserving code, commands and errors. */
  compactResponse?: boolean
  /** Shown to the user when the run starts, such as why a model was chosen. */
  note?: string
  attachments?: OutgoingAttachment[]
  model: ModelRef
}

export interface UpdateStatus {
  state: 'unavailable' | 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'error'
  currentVersion: string
  /** When the published version was last read, in this session. Without it, "idle" says nothing yet. */
  checkedAt?: number
  version?: string
  percent?: number
  message?: string
}

export interface TerminalSession {
  id: string
  threadId: string
  workspace: string
  title: string
  exitCode?: number
}

export interface TerminalSnapshot {
  data: string
  sequence: number
}

export type UniEvent =
  | { type: 'terminal-data'; id: string; sequence: number; data: string }
  | { type: 'terminal-changed'; terminal: TerminalSession }
  | { type: 'terminal-closed'; id: string }
  | { type: 'process-changed'; process: ProcessInfo }
  | { type: 'process-removed'; id: string }
  /** More output from a process, to append. */
  | { type: 'process-output'; id: string; text: string }
  | { type: 'preview-state'; workspace: string; state: PreviewState }
  | { type: 'preview-log'; workspace: string; entry: PreviewLog }
  /** The agent opened the preview of this project: the screen shows it if the project is on screen. */
  | { type: 'preview-show'; workspace: string }
  /** Review drafts of a pull request changed, by the person or by the agent. */
  | { type: 'review-drafts'; root: string; number: number; count: number }
  | { type: 'update'; status: UpdateStatus }
  | { type: 'thread'; thread: Thread }
  | { type: 'threads'; threads: ThreadSummary[] }
  /** `outcome` comes with `running: false` for a conversation run (not for compaction), and `stop` when it ended early. */
  | { type: 'run'; threadId: string; running: boolean; outcome?: 'completed' | 'aborted' | 'error'; stop?: RunStop }
  /** Asks the screen to open a conversation, e.g. after a click on a system notification. */
  | { type: 'open-thread'; threadId: string }
  /** Opens the conversation and leaves `text` in its message box, unsent (from a prototype window). */
  | { type: 'prefill'; threadId: string; text: string }
  | { type: 'delta'; threadId: string; kind: 'text' | 'reasoning'; text: string }
  | { type: 'reset'; threadId: string }
  | { type: 'approval'; threadId: string; approval: ApprovalRequest }
  | { type: 'approval-done'; threadId: string; id: string }
  | { type: 'question'; threadId: string; request: QuestionRequest }
  | { type: 'question-done'; threadId: string; id: string }
  | { type: 'notice'; threadId: string; text: string }
  /** More output from a tool still running (a command), to append. Never stored nor sent to models. */
  | { type: 'tool-output'; threadId: string; callId: string; text: string }
  /** A call cleared its checks and approval and began running. Screen only. */
  | { type: 'tool-start'; threadId: string; callId: string }
  | { type: 'error'; threadId: string; text: string }
  | { type: 'mcp'; servers: McpStatus[] }
  | { type: 'models-changed' }

export const NEW_THREAD_TITLE = 'Nova conversa'
/** The task list a model keeps while it works. The interface draws it instead of a tool row. */
export const PLAN_TOOL = 'update_plan'
/** Questions with options to click. The interface draws a card, and the answer is the tool's result. */
export const ASK_TOOL = 'ask_user'
/** Loads a skill's instructions or one of its files. Read-only, and always on the list. */
export const SKILL_TOOL = 'use_skill'

export interface ProviderView {
  id: string
  name: string
  protocol: Protocol
  baseUrl: string
  defaultBaseUrl: string
  custom: boolean
  local: boolean
  needsKey: boolean
  keySource: 'saved' | 'env' | null
  envKey?: string
  keyUrl?: string
}

export interface ProviderTest {
  ok: boolean
  count?: number
  error?: string
}

export interface ModelListing {
  models: ModelInfo[]
  errors: Record<string, string>
}

export interface McpStatus {
  name: string
  transport: 'stdio' | 'http'
  /** The command line or URL, with no secret values. */
  target: string
  secretNames: string[]
  status: 'connecting' | 'connected' | 'error'
  error?: string
  tools: { name: string; description: string }[]
}

export interface GitFile {
  path: string
  /** Porcelain codes: the staged state and the working tree state. "." means unchanged. */
  index: string
  worktree: string
  renamedFrom?: string
  untracked?: boolean
  conflicted?: boolean
  /** A submodule inside this repository. Its own changes belong to its own repository. */
  submodule?: boolean
}

/** A repository inside the project. `path` is relative to the project, and empty for its root. */
export interface RepoRef {
  path: string
  name: string
  kind: 'root' | 'submodule' | 'nested'
  /** Another folder of a repository, on its own branch (`git worktree`). */
  worktree?: boolean
  /** The repository in this project the worktree belongs to, when it is one of them. */
  worktreeOf?: string
}

export interface ProjectRepos {
  repos: RepoRef[]
  /** Submodules declared by the root repository that haven't been downloaded. */
  uninitializedSubmodules: string[]
}

export interface GitBranch {
  name: string
  current: boolean
  remote: boolean
}

export interface GitCommit {
  hash: string
  subject: string
  author: string
  /** Seconds since the epoch. */
  at: number
}

/** A local change that the commits to bring also touch, so a fast-forward refuses it. */
export interface GitOverlap {
  path: string
  /** Not tracked yet, and the incoming commits create a file with this name. */
  untracked?: boolean
  /** Untracked, with the same contents as the incoming file: setting it aside loses nothing. */
  same?: boolean
  submodule?: boolean
}

/** Local changes set aside to bring commits in, while they are put back on top of them. */
export interface GitReapply {
  upstream: string
  /** Where the person's version and the incoming one clash. */
  conflicted: string[]
  /** The conflicted files that still have conflict markers. */
  unresolved: string[]
  /** The other files that were set aside, already in place. */
  ready: string[]
}

export interface GitStatus {
  isRepo: boolean
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  hasRemote: boolean
  files: GitFile[]
  branches: GitBranch[]
  commits: GitCommit[]
  /** Only when the branch is behind its upstream, not ahead, and local changes are in the way. */
  overlap?: GitOverlap[]
  /** After "Guardar, trazer e reaplicar" hit a conflict, until the person concludes or cancels. */
  reapply?: GitReapply
}

export type GitAction =
  | { type: 'stage'; paths: string[] }
  | { type: 'unstage'; paths: string[] }
  | { type: 'discard'; paths: string[] }
  | { type: 'commit'; message: string }
  | { type: 'switch'; branch: string }
  | { type: 'create-branch'; branch: string }
  | { type: 'fetch' }
  | { type: 'pull' }
  | { type: 'push' }
  | { type: 'sync' }
  /** Adds the file, or the folder it is in, to the repository's .gitignore, and stops tracking what Git tracked. */
  | { type: 'ignore'; path: string; scope: 'file' | 'folder' }
  /** Both sides have new commits: joins them by rebase or merge, then sends. A conflict undoes it. */
  | { type: 'integrate'; strategy: 'rebase' | 'merge' }
  /**
   * Sets aside the local changes the incoming commits touch, fast-forwards, and puts them back.
   * `replace` names new files that differ from the incoming ones: the person's copy goes to the stash.
   */
  | { type: 'stash-and-sync'; replace: string[] }
  /** While reapplying, keeps one side of a conflicted file. */
  | { type: 'take'; path: string; side: 'mine' | 'remote' }
  | { type: 'finish-reapply' }
  /** Back to how it was before "Guardar, trazer e reaplicar". */
  | { type: 'cancel-reapply' }
  | { type: 'init' }
  | { type: 'init-submodules' }

export interface PullRequest {
  number: number
  title: string
  branch: string
  url: string
  author: string
  draft: boolean
  review: string | null
  /** Its checks in one state; null when it has none. */
  checks: CheckState | null
}

export interface PrListing {
  /** False when the GitHub CLI isn't installed. */
  available: boolean
  prs: PullRequest[]
  error?: string
}

export interface ProjectFile {
  text: string
  truncated: boolean
  binary: boolean
  /** SHA-256 of the bytes on disk: a save is refused if the file no longer has them. */
  hash: string
  /** The bytes aren't UTF-8. The text reads, but saving it would change bytes nobody touched. */
  notUtf8?: boolean
}

/** What saving from the file viewer did. `changed`: the file changed on disk since it was read, and nothing was written. */
export type ProjectSave = { status: 'saved'; file: ProjectFile } | { status: 'changed' }

/** Raster images the file viewer draws, with the type each one is sent as. SVG is text, and is drawn from it. */
const VIEWER_IMAGES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon'
}

/** The image type for the viewer, from the file's extension, or null when it is not one it draws. */
export function viewerImageType(path: string): string | null {
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase()
  return (extension && VIEWER_IMAGES[extension]) || null
}

/**
 * How a project file opens. Images are drawn in the viewer; HTML and PDF are rendered in windows
 * of their own, isolated from the app; Markdown reads formatted. The rest is text to edit.
 */
export type FileView = 'image' | 'svg' | 'pdf' | 'html' | 'markdown' | 'text'

export function fileView(path: string): FileView {
  if (viewerImageType(path)) return 'image'
  if (/\.svg$/i.test(path)) return 'svg'
  if (/\.pdf$/i.test(path)) return 'pdf'
  if (/\.html?$/i.test(path)) return 'html'
  if (/\.(md|markdown|mdx)$/i.test(path)) return 'markdown'
  return 'text'
}

export type FileOpenMode = 'preview' | 'external' | 'folder'

/** Shown by the app's own window: PDFs in Chromium's viewer, images as they are. */
export function canPreviewFile(path: string): boolean {
  return /\.(pdf|png|jpe?g|gif|webp)$/i.test(path)
}

/**
 * The default app may only open documents. A link written by a model must never
 * start a program or a script, and macro-enabled Office formats stay out too.
 */
export function canOpenExternally(path: string): boolean {
  return /\.(pdf|png|jpe?g|gif|webp|txt|md|csv|json|xml|log|docx|xlsx|pptx|odt|ods|odp|rtf)$/i.test(path)
}

/** What clicking a link to a project file does: its own window, the default app, or the text viewer. */
export function fileLinkAction(path: string): 'preview' | 'external' | 'text' {
  if (canPreviewFile(path)) return 'preview'
  if (/\.(docx|xlsx|pptx|odt|ods|odp|rtf)$/i.test(path)) return 'external'
  return 'text'
}

export interface Preferences {
  theme: 'system' | 'light' | 'dark'
  memory: string
  lastModel: ModelRef | null
  /** The conversation on screen, so the app reopens on it after closing or restarting. */
  lastThreadId?: string
  permissionMode: PermissionMode
  effort: Effort | null
  /** Let Claudio choose the model for each message. */
  autoModel: boolean
  /** Prefer lower-cost model choices and low effort unless the user overrides it. */
  economyMode: boolean
  performanceProfile?: 'economy' | 'balanced' | 'performance'
  /** Ask before starting a turn whose estimated cost reaches this value. */
  warnCostUsd: number
  /** Prices typed in by hand, by `provider/model`, for models the public catalog doesn't know. They win over the catalog. */
  priceOverrides?: Record<string, ModelPricing>
  /** What the person pays each month for a subscription, in US dollars, to compare with API prices. */
  planUsd?: number
  /** System notifications when the window is not in front. On unless turned off. */
  notifications?: boolean
  /** Widths in pixels the person dragged the side columns to. A missing one keeps the layout's own width. */
  columnWidths?: { sidebar?: number; panel?: number; terminal?: number }
  /** The sidebar compacted to a strip of buttons. Its saved width comes back when it opens again. */
  sidebarCompact?: boolean
  /**
   * A command each project runs after the agent edits files (`npm run typecheck`, say), by the
   * project folder exactly as the conversation stores it. Typed in by the person, so it runs without asking.
   */
  projectChecks?: Record<string, string>
  /** Folders the app reads skills from, by `SkillSourceId`. A missing one is read. */
  skillSources?: Partial<Record<SkillSourceId, boolean>>
  /** Skills turned off, by `skillKey` (`source/name`). */
  disabledSkills?: string[]
}

/** Everything the renderer may ask of the main process. Secrets only ever flow inward. */
export type RevertStatus = 'restored' | 'removed' | 'changed-since' | 'no-backup' | 'unrestorable' | 'already' | 'error'

export interface RevertResult {
  /** Id of the change, which is unique: tool call ids can repeat across turns. */
  id: string
  path: string
  status: RevertStatus
  message?: string
}

/** A file the agent changed, with enough to undo it. Hashes are of the bytes; null means no file. */
export interface ChangeRecord {
  id: string
  callId: string
  tool: string
  at: number
  path: string
  before: string | null
  after: string | null
  restorable: boolean
  reverted: boolean
}

export interface UniApi {
  platform: string
  updates: {
    status(): Promise<UpdateStatus>
    check(): Promise<UpdateStatus>
    download(): Promise<UpdateStatus>
    install(): Promise<void>
  }
  prefs: {
    get(): Promise<Preferences>
    set(patch: Partial<Preferences>): Promise<Preferences>
  }
  providers: {
    list(): Promise<ProviderView[]>
    setKey(id: string, key: string | null): Promise<ProviderView[]>
    setBaseUrl(id: string, baseUrl: string | null): Promise<ProviderView[]>
    addCustom(input: { name: string; protocol: Protocol; baseUrl: string; key?: string }): Promise<ProviderView[]>
    removeCustom(id: string): Promise<ProviderView[]>
    test(id: string): Promise<ProviderTest>
  }
  models: {
    list(refresh?: boolean): Promise<ModelListing>
  }
  threads: {
    list(): Promise<ThreadSummary[]>
    get(id: string): Promise<Thread | null>
    create(workspace: string | null, model: ModelRef | null): Promise<Thread>
    /** Deletes the conversation and its activity log. The numbers of what it cost stay in Gastos. */
    remove(id: string): Promise<ThreadSummary[]>
    /** Rejects while the conversation runs. */
    setArchived(id: string, archived: boolean): Promise<ThreadSummary[]>
    rename(id: string, title: string): Promise<void>
    setWorkspace(id: string, workspace: string | null): Promise<Thread>
    setModel(id: string, model: ModelRef): Promise<void>
  }
  spending: {
    /** Every paid model call in every saved conversation; prices are applied by the screen. */
    list(): Promise<SpendData>
  }
  activity: {
    /** The most recent entries of the conversation's activity log, oldest first. */
    list(threadId: string): Promise<ActivityEntry[]>
  }
  restore: {
    list(threadId: string): Promise<ChangeRecord[]>
    /** Undoes the given changes, or every change not yet undone when no ids are given. */
    revert(threadId: string, changeIds?: string[]): Promise<RevertResult[]>
  }
  chat: {
    send(request: SendRequest): Promise<void>
    /** Summarizes the older part of the conversation. Rejects with the reason when it can't. */
    compact(threadId: string, model: ModelRef): Promise<void>
    stop(threadId: string): Promise<void>
    respond(threadId: string, approvalId: string, decision: ApprovalDecision): Promise<void>
    /** Null means the person skipped the questions. */
    answer(threadId: string, requestId: string, answers: QuestionAnswer[] | null): Promise<void>
    /** What the main process is doing now, so a reloaded window can show it again. */
    pending(): Promise<PendingState>
  }
  mcp: {
    list(): Promise<McpStatus[]>
    /** Accepts the common { "mcpServers": { ... } } JSON format. */
    add(json: string): Promise<McpStatus[]>
    remove(name: string): Promise<McpStatus[]>
    reconnect(name: string): Promise<McpStatus[]>
  }
  skills: {
    /** Every skill found for the conversation's project and the person's own folders, turned off ones included. */
    list(threadId: string | null): Promise<SkillInfo[]>
    /** Creates `<name>/SKILL.md` in the app's own skills folder and opens it in the default editor. */
    create(name: string): Promise<void>
    /** Opens a skill's SKILL.md in the default editor. */
    open(threadId: string | null, source: SkillSourceId, name: string): Promise<void>
  }
  terminal: {
    list(): Promise<TerminalSession[]>
    /** A script opens a dedicated PowerShell session, without shell interpolation. */
    create(threadId: string, scriptPath?: string, directory?: string): Promise<TerminalSession>
    read(id: string): Promise<TerminalSnapshot>
    write(id: string, data: string): Promise<void>
    resize(id: string, cols: number, rows: number): Promise<void>
    close(id: string): Promise<void>
  }
  github: {
    /** The newest run of each workflow on the branch checked out. */
    ci(threadId: string, repo: string): Promise<CiListing>
    /** The text "Consertar com o agente" puts in the message box, with the failed steps' log. */
    ciFix(threadId: string, repo: string, runId: number): Promise<string>
    issues(threadId: string, repo: string): Promise<IssueListing>
    /** Creates (or switches to) the issue's branch and returns the text for a new conversation. */
    startIssue(threadId: string, repo: string, number: number): Promise<{ branch: string; created: boolean; text: string; status: GitStatus }>
    review(threadId: string, repo: string, number: number): Promise<PrReview>
    draftCounts(threadId: string, repo: string): Promise<Record<number, number>>
    drafts(threadId: string, repo: string, number: number): Promise<ReviewComment[]>
    addDraft(threadId: string, repo: string, number: number, input: { path: string; line: number; side: ReviewSide; body: string }): Promise<void>
    updateDraft(threadId: string, repo: string, number: number, id: string, body: string): Promise<void>
    removeDraft(threadId: string, repo: string, number: number, id: string): Promise<void>
    /** Sends the drafts and the summary to GitHub as one review. Returns its address. */
    publishReview(threadId: string, repo: string, number: number, input: { body: string; event: ReviewEvent }): Promise<string>
  }
  processes: {
    /** The project's processes, running or recently ended. */
    list(threadId: string): Promise<ProcessInfo[]>
    start(threadId: string, command: string): Promise<ProcessInfo>
    stop(id: string): Promise<ProcessInfo>
    restart(id: string): Promise<ProcessInfo>
    /** Takes an ended process off the list. */
    remove(id: string): Promise<void>
    read(id: string): Promise<{ process: ProcessInfo; output: string }>
    /** Commands that usually start the project's server, from its own files. */
    suggestions(threadId: string): Promise<string[]>
  }
  preview: {
    state(threadId: string): Promise<PreviewState>
    /** Opens what was typed in the address bar (`localhost:5173` works) and waits for the page. */
    open(threadId: string, address: string): Promise<PreviewState & { failure?: string }>
    reload(threadId: string): Promise<PreviewState & { failure?: string }>
    back(threadId: string): Promise<void>
    forward(threadId: string): Promise<void>
    setWidth(threadId: string, width: number | null): Promise<PreviewState>
    /** Where the panel's viewport is in the window, or null to hide the page. */
    place(threadId: string, area: { x: number; y: number; width: number; height: number } | null): Promise<void>
    logs(threadId: string): Promise<PreviewLog[]>
    clearLogs(threadId: string): Promise<void>
    /** Opens the page on screen in the system browser. */
    openExternal(threadId: string): Promise<void>
    /** What the project's preview had when the app was last closed. Servers are offered again, never started. */
    remembered(threadId: string): Promise<{ open: boolean; url: string | null; commands: string[] }>
    /** Tells the app whether the panel is showing, to restore it next time. */
    setOpen(threadId: string, open: boolean): Promise<void>
  }
  attachments: {
    /** A data URL for showing a stored image. */
    preview(ref: string): Promise<string | null>
  }
  project: {
    repos(threadId: string): Promise<ProjectRepos>
    git(threadId: string, repo: string): Promise<GitStatus>
    act(threadId: string, repo: string, action: GitAction): Promise<GitStatus>
    diff(threadId: string, repo: string, path: string, staged: boolean): Promise<string>
    prs(threadId: string, repo: string): Promise<PrListing>
    createPr(threadId: string, repo: string, input: { title: string; body: string }): Promise<string>
    checkoutPr(threadId: string, repo: string, number: number): Promise<GitStatus>
    /** Has a model read the changes and write the commit message. */
    commitMessage(threadId: string, repo: string, model: ModelRef): Promise<string>
    /** Has a model write the title and description from the branch's commits, and opens the PR. Returns its URL. */
    magicPr(threadId: string, repo: string, model: ModelRef): Promise<string>
    /** Renames a file or folder of the project in place. Returns its new path. */
    renameEntry(threadId: string, path: string, name: string): Promise<string>
    /** Copies files or folders into a folder of the project, never over what exists. Returns the new paths. */
    copyEntries(threadId: string, paths: string[], directory: string): Promise<string[]>
    /** Sends a file or folder of the project to the trash. */
    trashEntry(threadId: string, path: string): Promise<void>
    files(threadId: string): Promise<string[]>
    /** Commands that look like a project check (typecheck, lint, tests), from the project's own files. */
    checkSuggestions(threadId: string): Promise<string[]>
    directory(threadId: string, directory: string): Promise<string[]>
    read(threadId: string, path: string): Promise<ProjectFile>
    /** A raster image of the project as a data URL, for the file viewer. */
    image(threadId: string, path: string): Promise<string>
    /** Saves text the person edited, unless the file no longer has the bytes `baseHash` was read from. */
    write(threadId: string, path: string, text: string, baseHash: string): Promise<ProjectSave>
    /** The given paths that are files inside the project (at most 50 are checked). */
    existingFiles(threadId: string, paths: string[]): Promise<string[]>
    /** Shows a project file in its own window, in the default app, or in its folder. */
    open(threadId: string, path: string, mode: FileOpenMode): Promise<void>
    /** The screens in `prototypes/` and whether DESIGN.md exists. */
    prototypes(threadId: string): Promise<PrototypeListing>
    /** Opens a screen in the isolated preview window. */
    openPrototype(threadId: string, path: string): Promise<void>
    /** Opens any HTML file of the project in the same isolated window, served from its own folder. */
    openPage(threadId: string, path: string): Promise<void>
  }
  system: {
    pickFolder(): Promise<string | null>
    /** Asks where to put it, clones, and returns the new folder (null if the person cancelled). */
    cloneRepository(url: string): Promise<string | null>
    openExternal(url: string): Promise<void>
    copyText(text: string): Promise<void>
    toolCount(workspace: string | null): Promise<number>
  }
  on(listener: (event: UniEvent) => void): () => void
}

export function modelKey(ref: ModelRef): string {
  return `${ref.provider}/${ref.id}`
}

export function sameModel(a: ModelRef | null | undefined, b: ModelRef | null | undefined): boolean {
  return !!a && !!b && a.provider === b.provider && a.id === b.id
}

/** A user-role message the app wrote itself (only app context, such as a failed project check). It starts no task. */
export function isAppMessage(message: Message): boolean {
  return message.role === 'user' && message.parts.length > 0 && message.parts.every((part) => part.type === 'text' && part.appContext !== undefined)
}
